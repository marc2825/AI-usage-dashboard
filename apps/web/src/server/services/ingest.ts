/**
 * Sync ingestion.
 *
 * Guarantees:
 *  - Idempotent per (device, batchId): a retried batch is a no-op.
 *  - The same provider account reported by several devices maps to ONE account
 *    row (user_id, provider, fingerprint) → never double counted.
 *  - The same pool reported by several devices/sources maps to ONE pool row
 *    (account_id, key); `pool_latest` only moves forward in `observed_at`, so an
 *    older snapshot (offline replay, slow device) never overwrites a newer one.
 *  - Device clock skew is corrected; observations from the future are clamped.
 *  - History rows are deduplicated by (pool_id, snapshot_id) and thinned when the
 *    value did not change.
 */
import { and, eq, sql } from 'drizzle-orm';
import type { PoolSnapshot, SyncRequest, SyncResponse } from '@aiusage/core';
import { safeErrorMessage } from '@aiusage/core';
import type { Deps, Principal } from '../context';
import { accountDevices, accounts, devices, poolLatest, quotaPools, syncEvents, usageSnapshots } from '../db/schema';
import { HttpError } from '../http';

const SKEW_CORRECT_THRESHOLD_S = 120;
const HISTORY_THIN_MS = 15 * 60_000;

function rowsOf<T>(res: unknown): T[] {
  return (Array.isArray(res) ? res : ((res as { rows?: T[] }).rows ?? [])) as T[];
}

export async function ingestSync(deps: Deps, principal: Principal, body: SyncRequest): Promise<SyncResponse> {
  if (principal.kind !== 'device' || !principal.deviceId) throw new HttpError(403, 'sync requires a device token');
  const deviceId = principal.deviceId;
  const userId = principal.userId;
  const serverNow = deps.now();
  const skew = Math.round((serverNow.getTime() - new Date(body.sentAt).getTime()) / 1000);
  const correct = Math.abs(skew) > SKEW_CORRECT_THRESHOLD_S ? skew * 1000 : 0;
  const fixTime = (iso: string): Date => {
    const t = new Date(new Date(iso).getTime() + correct);
    return t.getTime() > serverNow.getTime() ? serverNow : t;
  };
  const snapshotCount = body.accounts.reduce((n, a) => n + a.pools.length, 0);

  return deps.db.transaction(async (tx) => {
    const ev = await tx
      .insert(syncEvents)
      .values({ userId, deviceId, batchId: body.batchId, receivedAt: serverNow, accountCount: body.accounts.length, snapshotCount, clockSkewSeconds: skew })
      .onConflictDoNothing({ target: [syncEvents.deviceId, syncEvents.batchId] })
      .returning({ id: syncEvents.id });

    await tx
      .update(devices)
      .set({
        lastSeenAt: serverNow,
        lastSyncAt: serverNow,
        collectorVersion: body.collector.version,
        platform: body.collector.platform,
        intervalSeconds: body.intervalSeconds,
        lifecycle: body.lifecycle,
        clockSkewSeconds: skew,
        ...(body.resumedAfterSeconds ? { lastResumeGapSeconds: body.resumedAfterSeconds } : {}),
      })
      .where(and(eq(devices.id, deviceId), eq(devices.userId, userId)));

    if (!ev.length) {
      return { ok: true, batchId: body.batchId, serverTime: serverNow.toISOString(), duplicate: true, accepted: 0, ignoredOlder: 0, accounts: 0, clockSkewSeconds: skew };
    }

    let accepted = 0;
    let ignoredOlder = 0;
    for (const a of body.accounts) {
      const [acc] = await tx
        .insert(accounts)
        .values({
          userId,
          provider: a.provider,
          service: a.service ?? null,
          fingerprint: a.fingerprint,
          identityKind: a.identityKind,
          label: a.label,
          plan: a.plan ?? null,
          emailMasked: a.emailMasked ?? null,
          email: a.email ?? null,
        })
        .onConflictDoUpdate({
          target: [accounts.userId, accounts.provider, accounts.fingerprint],
          set: {
            label: a.label,
            service: sql`coalesce(${a.service ?? null}, ${accounts.service})`,
            plan: sql`coalesce(${a.plan ?? null}, ${accounts.plan})`,
            emailMasked: a.emailMasked ?? null,
            email: a.email ?? null,
            updatedAt: serverNow,
          },
        })
        .returning({ id: accounts.id });
      const accountId = acc!.id;

      const checkedAt = fixTime(a.checkedAt);
      await tx
        .insert(accountDevices)
        .values({ accountId, deviceId, status: a.status, errorCode: a.error?.code ?? null, errorMessage: a.error ? safeErrorMessage(a.error.message) : null, checkedAt })
        .onConflictDoUpdate({
          target: [accountDevices.accountId, accountDevices.deviceId],
          set: { status: a.status, errorCode: a.error?.code ?? null, errorMessage: a.error ? safeErrorMessage(a.error.message) : null, checkedAt },
          setWhere: sql`${accountDevices.checkedAt} <= ${checkedAt.toISOString()}`,
        });

      // Process oldest first so history is in order and latest ends up newest.
      const pools = [...a.pools].sort((x, y) => x.observedAt.localeCompare(y.observedAt));
      for (const p of pools) {
        const r = await upsertPool(tx as unknown as Deps['db'], accountId, deviceId, p, fixTime(p.observedAt), serverNow);
        if (r === 'accepted') accepted++;
        else if (r === 'older') ignoredOlder++;
      }
    }
    await tx.update(syncEvents).set({ accepted, ignoredOlder }).where(eq(syncEvents.id, ev[0]!.id));
    return { ok: true, batchId: body.batchId, serverTime: serverNow.toISOString(), duplicate: false, accepted, ignoredOlder, accounts: body.accounts.length, clockSkewSeconds: skew };
  });
}

type Tx = Deps['db'];

async function upsertPool(tx: Tx, accountId: string, deviceId: string, p: PoolSnapshot, observedAt: Date, receivedAt: Date): Promise<'accepted' | 'older' | 'same'> {
  const [pool] = await tx
    .insert(quotaPools)
    .values({
      accountId,
      key: p.key,
      label: p.label,
      unit: p.unit,
      windowKind: p.windowKind,
      windowSeconds: p.windowSeconds ?? null,
      models: p.models ?? null,
      sharedWith: p.sharedWith ?? null,
      parentKey: p.parentKey ?? null,
    })
    .onConflictDoUpdate({
      target: [quotaPools.accountId, quotaPools.key],
      set: {
        label: p.label,
        unit: p.unit,
        windowKind: p.windowKind,
        windowSeconds: p.windowSeconds ?? null,
        models: p.models ?? null,
        sharedWith: p.sharedWith ?? null,
        parentKey: p.parentKey ?? null,
        updatedAt: receivedAt,
      },
    })
    .returning({ id: quotaPools.id });
  const poolId = pool!.id;

  const values = {
    used: p.used ?? null,
    limit: p.limit ?? null,
    remaining: p.remaining ?? null,
    usedPercent: p.usedPercent ?? null,
    status: p.status,
    resetsAt: p.resetsAt ? new Date(p.resetsAt) : null,
  };

  const prev = (await tx.select().from(poolLatest).where(eq(poolLatest.poolId, poolId)).limit(1))[0];
  const sameValues =
    !!prev &&
    prev.used === values.used &&
    prev.limit === values.limit &&
    prev.remaining === values.remaining &&
    prev.usedPercent === values.usedPercent &&
    prev.status === values.status &&
    (prev.resetsAt?.getTime() ?? null) === (values.resetsAt?.getTime() ?? null);

  // History: skip when unchanged and recent (thinning); dedupe by snapshot id.
  if (!(sameValues && prev && observedAt.getTime() - prev.observedAt.getTime() < HISTORY_THIN_MS && observedAt >= prev.observedAt)) {
    await tx
      .insert(usageSnapshots)
      .values({ poolId, snapshotId: p.snapshotId, deviceId, observedAt, receivedAt, ...values, confidence: p.confidence, sourceAdapter: p.source.adapter })
      .onConflictDoNothing({ target: [usageSnapshots.poolId, usageSnapshots.snapshotId] });
  }

  const updated = await tx
    .insert(poolLatest)
    .values({ poolId, snapshotId: p.snapshotId, deviceId, observedAt, receivedAt, ...values, resetText: p.resetText ?? null, source: p.source, confidence: p.confidence })
    .onConflictDoUpdate({
      target: poolLatest.poolId,
      set: {
        snapshotId: p.snapshotId,
        deviceId,
        observedAt,
        receivedAt,
        ...values,
        resetText: p.resetText ?? null,
        source: p.source,
        confidence: p.confidence,
      },
      setWhere: sql`${poolLatest.observedAt} < ${observedAt.toISOString()}`,
    })
    .returning({ poolId: poolLatest.poolId });
  if (updated.length) return 'accepted';
  return prev && prev.observedAt.getTime() > observedAt.getTime() ? 'older' : 'same';
}

export { rowsOf };
