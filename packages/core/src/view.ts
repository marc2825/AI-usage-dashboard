/**
 * View-model builder shared by the cloud widget API, the collector's local server,
 * the Windows widget and the Scriptable widget. Keeps prioritization, freshness and
 * color/level rules identical on every surface.
 */
import { formatPlan } from './format';
import { PROVIDER_ORDER, providerName } from './providers';
import {
  DEFAULT_THRESHOLDS,
  freshnessOf,
  levelLabel,
  levelOf,
  remainingAmountOf,
  remainingPercentOf,
  secondsUntil,
  usedPercentOf,
  type Freshness,
  type Level,
  type Thresholds,
} from './quota';
import type { AccountStatus, Confidence, PoolStatus, QuotaUnit, WindowKind } from './model';

export interface PoolInput {
  key: string;
  label: string;
  unit: QuotaUnit;
  windowKind: WindowKind;
  windowSeconds?: number | null;
  models?: string[] | null;
  parentKey?: string | null;
  used?: number | null;
  limit?: number | null;
  remaining?: number | null;
  usedPercent?: number | null;
  status: PoolStatus;
  resetsAt?: string | null;
  resetText?: string | null;
  observedAt: string;
  confidence: Confidence;
  sourceLabel?: string | null;
}

export interface AccountInput {
  id: string;
  provider: string;
  service?: string | null;
  label: string;
  plan?: string | null;
  favorite?: boolean;
  hidden?: boolean;
  sortOrder?: number | null;
  status: AccountStatus;
  errorMessage?: string | null;
  checkedAt?: string | null;
  emailMasked?: string | null;
  deviceNames?: string[];
  pools: PoolInput[];
}

export interface DeviceInput {
  id: string;
  name: string;
  platform?: string | null;
  lastSeenAt?: string | null;
  intervalSeconds?: number | null;
  lifecycle?: string | null;
  revoked?: boolean;
}

export type DeviceState = 'online' | 'late' | 'offline' | 'stopped' | 'never';

export interface WidgetPool {
  key: string;
  label: string;
  unit: QuotaUnit;
  windowKind: WindowKind;
  /** null when unknown or when the window reset after the last observation. */
  remainingPercent: number | null;
  usedPercent: number | null;
  remaining: number | null;
  limit: number | null;
  resetsAt: string | null;
  resetText: string | null;
  resetInSeconds: number | null;
  observedAt: string;
  freshness: Freshness;
  level: Level;
  levelText: string;
  confidence: Confidence;
  parentKey: string | null;
  sourceLabel: string | null;
}

export interface WidgetAccount {
  id: string;
  provider: string;
  providerName: string;
  service: string | null;
  label: string;
  plan: string | null;
  favorite: boolean;
  status: AccountStatus;
  statusText: string;
  errorMessage: string | null;
  checkedAt: string | null;
  lastObservedAt: string | null;
  emailMasked: string | null;
  deviceNames: string[];
  /** Lowest known remaining percent among fresh/stale pools (for sorting/summary). */
  minRemainingPercent: number | null;
  pools: WidgetPool[];
}

export interface WidgetDevice {
  id: string;
  name: string;
  platform: string | null;
  state: DeviceState;
  lastSeenAt: string | null;
}

export interface WidgetPayload {
  version: 1;
  generatedAt: string;
  thresholds: Thresholds;
  staleAfterSeconds: number;
  summary: { accounts: number; attention: number; stale: number; devicesOnline: number; devices: number };
  devices: WidgetDevice[];
  accounts: WidgetAccount[];
}

export type SortMode = 'priority' | 'remaining' | 'reset';

export interface BuildOptions {
  now?: Date;
  thresholds?: Thresholds;
  staleAfterSeconds?: number;
  sort?: SortMode;
  includeHidden?: boolean;
  /** Max accounts in payload (after sorting). */
  limit?: number;
  /** Max pools per account (after pool ordering). */
  poolsPerAccount?: number;
  provider?: string;
  accountIds?: string[];
  favoritesOnly?: boolean;
}

const STATUS_TEXT: Record<AccountStatus, string> = {
  ok: 'OK',
  auth_required: 'Sign-in required',
  not_installed: 'CLI not found',
  no_data: 'No data yet',
  error: 'Error',
  unsupported: 'Unsupported',
  disabled: 'Disabled',
};

export function accountStatusText(s: AccountStatus): string {
  return STATUS_TEXT[s] ?? s;
}

export function deviceStateOf(d: DeviceInput, now: Date): DeviceState {
  if (!d.lastSeenAt) return 'never';
  const age = (now.getTime() - new Date(d.lastSeenAt).getTime()) / 1000;
  if (d.lifecycle === 'stopping') return 'stopped';
  const interval = d.intervalSeconds ?? 600;
  if (age <= interval * 2 + 120) return 'online';
  if (age <= 6 * 3600) return 'late';
  return 'offline';
}

const WINDOW_ORDER: Record<string, number> = {
  rolling: 0,
  daily: 1,
  weekly: 2,
  monthly: 3,
  billing_period: 4,
  dynamic: 5,
  none: 6,
  unknown: 7,
};

export function buildPool(p: PoolInput, now: Date, thresholds: Thresholds, staleAfterSeconds: number): WidgetPool {
  const freshness = freshnessOf(p.observedAt, p.resetsAt, { now, staleAfterSeconds });
  const unlimited = p.status === 'unlimited';
  let remainingPercent = remainingPercentOf(p);
  let usedPercent = usedPercentOf(p);
  let remaining = remainingAmountOf(p);
  if (freshness === 'reset_passed') {
    // Never present pre-reset usage as current.
    remainingPercent = null;
    usedPercent = null;
    remaining = null;
  }
  const level = levelOf(remainingPercent, thresholds, unlimited);
  const resetPassed = freshness === 'reset_passed';
  return {
    key: p.key,
    label: p.label,
    unit: p.unit,
    windowKind: p.windowKind,
    remainingPercent: remainingPercent === null ? null : Math.round(remainingPercent * 10) / 10,
    usedPercent: usedPercent === null ? null : Math.round(usedPercent * 10) / 10,
    remaining,
    limit: p.limit ?? null,
    resetsAt: resetPassed ? null : p.resetsAt ?? null,
    resetText: resetPassed ? 'Reset since last update' : p.resetText ?? null,
    resetInSeconds: resetPassed ? null : secondsUntil(p.resetsAt, now),
    observedAt: p.observedAt,
    freshness,
    level,
    levelText: resetPassed ? 'Awaiting update' : levelLabel(level, remainingPercent),
    confidence: p.confidence,
    parentKey: p.parentKey ?? null,
    sourceLabel: p.sourceLabel ?? null,
  };
}

function poolOrder(a: WidgetPool, b: WidgetPool): number {
  // Parent pools before children; shorter windows first; then label.
  if (!!a.parentKey !== !!b.parentKey) return a.parentKey ? 1 : -1;
  const w = (WINDOW_ORDER[a.windowKind] ?? 9) - (WINDOW_ORDER[b.windowKind] ?? 9);
  if (w !== 0) return w;
  return a.label.localeCompare(b.label);
}

export function buildAccount(a: AccountInput, opts: Required<Pick<BuildOptions, 'thresholds' | 'staleAfterSeconds'>> & { now: Date; poolsPerAccount?: number }): WidgetAccount {
  const pools = a.pools.map((p) => buildPool(p, opts.now, opts.thresholds, opts.staleAfterSeconds)).sort(poolOrder);
  const known = pools.filter((p) => p.remainingPercent !== null && p.freshness !== 'reset_passed').map((p) => p.remainingPercent as number);
  const lastObservedAt = a.pools.reduce<string | null>((acc, p) => (!acc || p.observedAt > acc ? p.observedAt : acc), null);
  return {
    id: a.id,
    provider: a.provider,
    providerName: providerName(a.provider),
    service: a.service ?? null,
    label: a.label,
    plan: formatPlan(a.plan),
    favorite: !!a.favorite,
    status: a.status,
    statusText: accountStatusText(a.status),
    errorMessage: a.errorMessage ?? null,
    checkedAt: a.checkedAt ?? null,
    lastObservedAt,
    emailMasked: a.emailMasked ?? null,
    deviceNames: a.deviceNames ?? [],
    minRemainingPercent: known.length ? Math.min(...known) : null,
    pools: opts.poolsPerAccount ? pools.slice(0, opts.poolsPerAccount) : pools,
  };
}

function providerRank(p: string): number {
  const i = PROVIDER_ORDER.indexOf(p as never);
  return i === -1 ? 99 : i;
}

export function sortAccounts(accounts: WidgetAccount[], mode: SortMode, inputs?: Map<string, AccountInput>): WidgetAccount[] {
  const arr = [...accounts];
  const order = (a: WidgetAccount) => inputs?.get(a.id)?.sortOrder ?? Number.MAX_SAFE_INTEGER;
  const byPriority = (a: WidgetAccount, b: WidgetAccount) =>
    Number(b.favorite) - Number(a.favorite) ||
    order(a) - order(b) ||
    providerRank(a.provider) - providerRank(b.provider) ||
    a.label.localeCompare(b.label);
  if (mode === 'remaining') {
    arr.sort((a, b) => {
      const ra = a.minRemainingPercent ?? 1000;
      const rb = b.minRemainingPercent ?? 1000;
      return ra - rb || byPriority(a, b);
    });
  } else if (mode === 'reset') {
    const soonest = (a: WidgetAccount) =>
      Math.min(...a.pools.map((p) => p.resetInSeconds ?? Number.MAX_SAFE_INTEGER), Number.MAX_SAFE_INTEGER);
    arr.sort((a, b) => soonest(a) - soonest(b) || byPriority(a, b));
  } else {
    arr.sort(byPriority);
  }
  return arr;
}

export function buildWidgetPayload(accounts: AccountInput[], devices: DeviceInput[], options: BuildOptions = {}): WidgetPayload {
  const now = options.now ?? new Date();
  const thresholds = options.thresholds ?? DEFAULT_THRESHOLDS;
  const staleAfterSeconds = options.staleAfterSeconds ?? 30 * 60;
  const inputs = new Map(accounts.map((a) => [a.id, a]));
  let list = accounts.filter((a) => options.includeHidden || !a.hidden);
  if (options.provider) list = list.filter((a) => a.provider === options.provider);
  if (options.accountIds?.length) list = list.filter((a) => options.accountIds!.includes(a.id));
  if (options.favoritesOnly) list = list.filter((a) => a.favorite);
  const built = list.map((a) => buildAccount(a, { now, thresholds, staleAfterSeconds, poolsPerAccount: options.poolsPerAccount }));
  let sorted = sortAccounts(built, options.sort ?? 'priority', inputs);
  if (options.limit && options.limit > 0) sorted = sorted.slice(0, options.limit);
  const ds = devices
    .filter((d) => !d.revoked)
    .map<WidgetDevice>((d) => ({ id: d.id, name: d.name, platform: d.platform ?? null, state: deviceStateOf(d, now), lastSeenAt: d.lastSeenAt ?? null }));
  const attention = built.filter(
    (a) => a.status !== 'ok' || a.pools.some((p) => p.level === 'critical' && p.freshness !== 'reset_passed'),
  ).length;
  const stale = built.filter((a) => a.pools.length > 0 && a.pools.every((p) => p.freshness !== 'fresh')).length;
  return {
    version: 1,
    generatedAt: now.toISOString(),
    thresholds,
    staleAfterSeconds,
    summary: {
      accounts: built.length,
      attention,
      stale,
      devicesOnline: ds.filter((d) => d.state === 'online').length,
      devices: ds.length,
    },
    devices: ds,
    accounts: sorted,
  };
}
