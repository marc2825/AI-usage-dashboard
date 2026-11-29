import { and, asc, eq, gte, inArray, isNull, lte } from 'drizzle-orm';
import { DEFAULT_THRESHOLDS, buildWidgetPayload, type AccountInput, type AccountStatus, type DeviceInput, type BuildOptions, type WidgetPayload } from '@aiusage/core';
import type { Deps } from '../context';
import { accountDevices, accounts, devices, poolLatest, quotaPools, subscriptions, usageSnapshots, users, type UserSettings } from '../db/schema';
import { HttpError } from '../http';

export interface AccountDetail extends AccountInput {
  fingerprintKind: string;
  displayName: string | null;
  reportedLabel: string;
  subscription: {
    planName: string | null;
    priceAmount: string | null;
    currency: string | null;
    billingCycle: string | null;
    renewsAt: string | null;
    notes: string | null;
  } | null;
  devices: Array<{ deviceId: string; deviceName: string; status: AccountStatus; errorCode: string | null; errorMessage: string | null; checkedAt: string }>;
}

export async function getUserSettings(deps: Deps, userId: string): Promise<Required<UserSettings>> {
  const u = (await deps.db.select({ settings: users.settings }).from(users).where(eq(users.id, userId)).limit(1))[0];
  if (!u) throw new HttpError(404, 'user not found');
  const s = u.settings ?? {};
  return {
    thresholds: s.thresholds ?? DEFAULT_THRESHOLDS,
    staleAfterMinutes: s.staleAfterMinutes ?? 30,
    emailDisplay: s.emailDisplay ?? 'masked',
    retentionDays: s.retentionDays ?? deps.env.RETENTION_DAYS,
  };
}

/** Pick the account status to display from per-device statuses. */
export function aggregateStatus(rows: Array<{ status: string; checkedAt: Date; errorMessage: string | null }>): { status: AccountStatus; errorMessage: string | null; checkedAt: Date | null } {
  if (!rows.length) return { status: 'no_data', errorMessage: null, checkedAt: null };
  const sorted = [...rows].sort((a, b) => b.checkedAt.getTime() - a.checkedAt.getTime());
  const latest = sorted[0]!;
  const ok = sorted.find((r) => r.status === 'ok');
  // A device that is fine recently wins over another device's error (e.g. one PC signed out).
  if (ok && latest.checkedAt.getTime() - ok.checkedAt.getTime() < 2 * 3600_000) {
    return { status: 'ok', errorMessage: null, checkedAt: ok.checkedAt };
  }
  return { status: latest.status as AccountStatus, errorMessage: latest.errorMessage, checkedAt: latest.checkedAt };
}

export async function listDevices(deps: Deps, userId: string, includeRevoked = false) {
  const rows = await deps.db
    .select()
    .from(devices)
    .where(includeRevoked ? eq(devices.userId, userId) : and(eq(devices.userId, userId), isNull(devices.revokedAt)))
    .orderBy(asc(devices.createdAt));
  return rows;
}

export async function loadAccounts(deps: Deps, userId: string, opts: { accountId?: string } = {}): Promise<AccountDetail[]> {
  const settings = await getUserSettings(deps, userId);
  const accs = await deps.db
    .select()
    .from(accounts)
    .where(opts.accountId ? and(eq(accounts.userId, userId), eq(accounts.id, opts.accountId)) : eq(accounts.userId, userId))
    .orderBy(asc(accounts.sortOrder), asc(accounts.createdAt));
  if (!accs.length) return [];
  const ids = accs.map((a) => a.id);
  const [pools, devRows, subs] = await Promise.all([
    deps.db
      .select({ p: quotaPools, l: poolLatest })
      .from(quotaPools)
      .innerJoin(poolLatest, eq(poolLatest.poolId, quotaPools.id))
      .where(inArray(quotaPools.accountId, ids)),
    deps.db
      .select({ ad: accountDevices, name: devices.name, revoked: devices.revokedAt })
      .from(accountDevices)
      .innerJoin(devices, eq(devices.id, accountDevices.deviceId))
      .where(inArray(accountDevices.accountId, ids)),
    deps.db.select().from(subscriptions).where(inArray(subscriptions.accountId, ids)),
  ]);
  return accs.map<AccountDetail>((a) => {
    const ds = devRows.filter((d) => d.ad.accountId === a.id && !d.revoked);
    const st = aggregateStatus(ds.map((d) => ({ status: d.ad.status, checkedAt: d.ad.checkedAt, errorMessage: d.ad.errorMessage })));
    const sub = subs.find((s) => s.accountId === a.id);
    return {
      id: a.id,
      provider: a.provider,
      service: a.service,
      label: a.displayName ?? a.label,
      displayName: a.displayName,
      reportedLabel: a.label,
      fingerprintKind: a.identityKind,
      plan: sub?.planName ?? a.plan,
      favorite: a.favorite,
      hidden: a.hidden,
      sortOrder: a.sortOrder,
      status: st.status,
      errorMessage: st.errorMessage,
      checkedAt: st.checkedAt?.toISOString() ?? null,
      emailMasked: settings.emailDisplay === 'full' && a.email ? a.email : a.emailMasked,
      deviceNames: ds.map((d) => d.name),
      devices: ds.map((d) => ({
        deviceId: d.ad.deviceId,
        deviceName: d.name,
        status: d.ad.status as AccountStatus,
        errorCode: d.ad.errorCode,
        errorMessage: d.ad.errorMessage,
        checkedAt: d.ad.checkedAt.toISOString(),
      })),
      subscription: sub
        ? { planName: sub.planName, priceAmount: sub.priceAmount, currency: sub.currency, billingCycle: sub.billingCycle, renewsAt: sub.renewsAt, notes: sub.notes }
        : null,
      pools: pools
        .filter((x) => x.p.accountId === a.id)
        .map((x) => ({
          key: x.p.key,
          label: x.p.label,
          unit: x.p.unit as AccountInput['pools'][number]['unit'],
          windowKind: x.p.windowKind as AccountInput['pools'][number]['windowKind'],
          windowSeconds: x.p.windowSeconds,
          models: x.p.models,
          parentKey: x.p.parentKey,
          used: x.l.used,
          limit: x.l.limit,
          remaining: x.l.remaining,
          usedPercent: x.l.usedPercent,
          status: x.l.status as AccountInput['pools'][number]['status'],
          resetsAt: x.l.resetsAt?.toISOString() ?? null,
          resetText: x.l.resetText,
          observedAt: x.l.observedAt.toISOString(),
          confidence: x.l.confidence as AccountInput['pools'][number]['confidence'],
          sourceLabel: x.l.source.detail ? `${x.l.source.adapter}:${x.l.source.detail}` : x.l.source.adapter,
        })),
    };
  });
}

export function toDeviceInputs(rows: Awaited<ReturnType<typeof listDevices>>): DeviceInput[] {
  return rows.map((d) => ({
    id: d.id,
    name: d.name,
    platform: d.platform,
    lastSeenAt: d.lastSeenAt?.toISOString() ?? null,
    intervalSeconds: d.intervalSeconds,
    lifecycle: d.lifecycle,
    revoked: !!d.revokedAt,
  }));
}

export async function widgetPayload(deps: Deps, userId: string, opts: BuildOptions = {}): Promise<WidgetPayload> {
  const [settings, accs, devs] = await Promise.all([getUserSettings(deps, userId), loadAccounts(deps, userId), listDevices(deps, userId)]);
  return buildWidgetPayload(accs, toDeviceInputs(devs), {
    now: deps.now(),
    thresholds: settings.thresholds,
    staleAfterSeconds: settings.staleAfterMinutes * 60,
    ...opts,
  });
}

export interface HistoryPoint {
  t: string;
  usedPercent: number | null;
  used: number | null;
  limit: number | null;
  remaining: number | null;
  resetsAt: string | null;
}

export async function poolHistory(deps: Deps, userId: string, accountId: string, poolKey: string, from: Date, to: Date, maxPoints = 1000): Promise<{ pool: { key: string; label: string; unit: string }; points: HistoryPoint[] }> {
  const pool = (
    await deps.db
      .select({ id: quotaPools.id, key: quotaPools.key, label: quotaPools.label, unit: quotaPools.unit })
      .from(quotaPools)
      .innerJoin(accounts, eq(accounts.id, quotaPools.accountId))
      .where(and(eq(accounts.userId, userId), eq(accounts.id, accountId), eq(quotaPools.key, poolKey)))
      .limit(1)
  )[0];
  if (!pool) throw new HttpError(404, 'pool not found');
  const rows = await deps.db
    .select()
    .from(usageSnapshots)
    .where(and(eq(usageSnapshots.poolId, pool.id), gte(usageSnapshots.observedAt, from), lte(usageSnapshots.observedAt, to)))
    .orderBy(asc(usageSnapshots.observedAt))
    .limit(20_000);
  // Downsample evenly when there are too many points.
  const step = Math.max(1, Math.ceil(rows.length / maxPoints));
  const points = rows
    .filter((_, i) => i % step === 0 || i === rows.length - 1)
    .map<HistoryPoint>((r) => ({
      t: r.observedAt.toISOString(),
      usedPercent: r.usedPercent,
      used: r.used,
      limit: r.limit,
      remaining: r.remaining,
      resetsAt: r.resetsAt?.toISOString() ?? null,
    }));
  return { pool: { key: pool.key, label: pool.label, unit: pool.unit }, points };
}
