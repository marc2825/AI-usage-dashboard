/**
 * View-model builder shared by the cloud widget API, the collector's local server,
 * the web dashboard, the Windows widget and the Scriptable widget. Keeps
 * prioritization, freshness, effective-remaining and color/level rules identical
 * on every surface.
 */
import { formatPlan } from './format';
import { PROVIDER_ORDER, providerName, serviceName } from './providers';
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

/** Column a pool is shown in: the short (≤ 1 day) window, the weekly window, or "other". */
export type PoolSlot = 'short' | 'weekly' | 'other';

export interface WidgetPool {
  key: string;
  /** Label as reported by the collector. */
  label: string;
  /** Short Japanese display name ("5時間枠", "週間枠", "Fable", "クレジット"). */
  name: string;
  unit: QuotaUnit;
  windowKind: WindowKind;
  slot: PoolSlot;
  /** Own remaining percent. null when unknown or when the window reset after the last observation. */
  remainingPercent: number | null;
  /**
   * What can actually be used: for a pool nested in another (e.g. a Fable share inside
   * the weekly limit) the smaller of its own and its parent's remaining. Levels use this.
   */
  effectiveRemainingPercent: number | null;
  /** Label of the parent pool when that parent is the tighter limit. */
  limitedBy: string | null;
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

/**
 * - available: the tightest window still has room (≥ the warn threshold)
 * - waiting:   the tightest window is below the warn threshold (or exhausted)
 * - unavailable: no current value could be obtained
 */
export type AccountCategory = 'available' | 'waiting' | 'unavailable';

export interface NextReset {
  key: string;
  label: string;
  slot: PoolSlot;
  resetsAt: string;
  resetInSeconds: number;
}

export interface WidgetAccount {
  id: string;
  provider: string;
  providerName: string;
  service: string | null;
  /** "Codex", "Claude", "Antigravity", … */
  serviceName: string;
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
  category: AccountCategory;
  /** Effective remaining % of the tightest short/weekly window (what can be used now). */
  usablePercent: number | null;
  /** Key of the tightest window. */
  bindingKey: string | null;
  /** For "waiting": the reset of the tightest window. Otherwise the soonest reset. */
  nextReset: NextReset | null;
  /** Keys of the pools shown in the short and weekly columns. */
  slots: { short: string | null; weekly: string | null };
  /** True when every pool is older than the stale threshold or reset since observation. */
  stale: boolean;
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
  summary: {
    accounts: number;
    attention: number;
    stale: number;
    devicesOnline: number;
    devices: number;
    available: number;
    waiting: number;
    unavailable: number;
  };
  devices: WidgetDevice[];
  accounts: WidgetAccount[];
}

/**
 * - board: available first (most usable first), then waiting (soonest reset first), then unavailable
 * - priority: favorites, user order, provider
 * - remaining / reset: lowest remaining / soonest reset first
 */
export type SortMode = 'board' | 'priority' | 'remaining' | 'reset';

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
  ok: '正常',
  auth_required: '要サインイン',
  not_installed: 'CLI 未導入',
  no_data: 'データなし',
  error: 'エラー',
  unsupported: '非対応',
  disabled: '無効',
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

const round1 = (v: number | null) => (v === null ? null : Math.round(v * 10) / 10);

/** Which column a pool belongs to, before tie-breaking between candidates. */
function candidateSlot(p: { windowKind: WindowKind; windowSeconds?: number | null; parentKey?: string | null; models?: string[] | null; unit: QuotaUnit }): PoolSlot {
  if (p.parentKey || (p.models && p.models.length)) return 'other';
  if (p.unit !== 'percent' && p.unit !== 'unknown') return 'other';
  if (p.windowKind === 'weekly') return 'weekly';
  if (p.windowKind === 'daily') return 'short';
  if (p.windowKind === 'rolling' && (p.windowSeconds ?? 0) > 0 && (p.windowSeconds ?? 0) <= 24 * 3600) return 'short';
  return 'other';
}

const NAME_MAP: Array<[RegExp, string]> = [
  [/^(session \(5h\)|session|5h|5-hour|five[ _-]hour)$/i, '5時間枠'],
  [/^(weekly|weekly \(all models?\)|weekly usage|7d|seven[ _-]day)$/i, '週間枠'],
  [/^(daily|1d|24h)$/i, '日次枠'],
  [/^(monthly|monthly usage|30d)$/i, '月間枠'],
  [/^(usage )?credits$/i, 'クレジット'],
  [/^(spend limit|spend control)$/i, '利用額上限'],
  [/^prepaid balance$/i, 'プリペイド残高'],
  [/^api key limit$/i, 'API キー上限'],
  [/^usage$/i, '使用量'],
];

/** Short Japanese display name for a collector pool label. Unknown labels pass through. */
export function poolDisplayName(label: string): string {
  const t = label.trim();
  for (const [re, name] of NAME_MAP) if (re.test(t)) return name;
  const weeklyModel = /^weekly \((.+)\)$/i.exec(t);
  if (weeklyModel) return weeklyModel[1]!;
  const suffixed = /^(.+?)\s+(5h|weekly|daily|monthly|spend control)$/i.exec(t);
  if (suffixed) {
    const w = suffixed[2]!.toLowerCase();
    const jw = w === '5h' ? '5時間' : w === 'weekly' ? '週間' : w === 'daily' ? '日次' : w === 'monthly' ? '月間' : '利用額上限';
    return `${suffixed[1]}（${jw}）`;
  }
  return t;
}

export function buildPool(p: PoolInput, now: Date, thresholds: Thresholds, staleAfterSeconds: number): WidgetPool {
  const freshness = freshnessOf(p.observedAt, p.resetsAt, { now, staleAfterSeconds });
  const unlimited = p.status === 'unlimited';
  let remainingPercent = remainingPercentOf(p);
  let usedPercent = usedPercentOf(p);
  let remaining = remainingAmountOf(p);
  const resetPassed = freshness === 'reset_passed';
  if (resetPassed) {
    // Never present pre-reset usage as current.
    remainingPercent = null;
    usedPercent = null;
    remaining = null;
  }
  const level = levelOf(remainingPercent, thresholds, unlimited);
  return {
    key: p.key,
    label: p.label,
    name: poolDisplayName(p.label),
    unit: p.unit,
    windowKind: p.windowKind,
    slot: candidateSlot(p),
    remainingPercent: round1(remainingPercent),
    effectiveRemainingPercent: round1(remainingPercent),
    limitedBy: null,
    usedPercent: round1(usedPercent),
    remaining,
    limit: p.limit ?? null,
    resetsAt: resetPassed ? null : p.resetsAt ?? null,
    resetText: resetPassed ? 'リセット済み・更新待ち' : p.resetText ?? null,
    resetInSeconds: resetPassed ? null : secondsUntil(p.resetsAt, now),
    observedAt: p.observedAt,
    freshness,
    level,
    levelText: resetPassed ? '更新待ち' : levelLabel(level, remainingPercent),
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

/** Cap nested pools by their parent and recompute their level. Mutates and returns pools. */
export function applyParentLimits(pools: WidgetPool[], thresholds: Thresholds): WidgetPool[] {
  const byKey = new Map(pools.map((p) => [p.key, p]));
  for (const p of pools) {
    if (!p.parentKey) continue;
    const parent = byKey.get(p.parentKey);
    if (!parent || parent.effectiveRemainingPercent === null) continue;
    if (p.effectiveRemainingPercent === null) continue;
    if (parent.effectiveRemainingPercent < p.effectiveRemainingPercent) {
      p.effectiveRemainingPercent = parent.effectiveRemainingPercent;
      p.limitedBy = parent.name;
      p.level = levelOf(p.effectiveRemainingPercent, thresholds, false);
      p.levelText = levelLabel(p.level, p.effectiveRemainingPercent);
    }
  }
  return pools;
}

/**
 * Pick the pool shown in each column. When several pools qualify (e.g. two weekly
 * limits), the tighter one is shown and the others move to "other", so the columns
 * never overstate what is left.
 */
function assignSlots(pools: WidgetPool[]): { short: string | null; weekly: string | null } {
  const pick = (slot: PoolSlot): string | null => {
    const cands = pools.filter((p) => p.slot === slot);
    if (!cands.length) return null;
    const known = cands.filter((p) => p.effectiveRemainingPercent !== null);
    const chosen = (known.length ? known : cands).reduce((a, b) =>
      (a.effectiveRemainingPercent ?? 1000) <= (b.effectiveRemainingPercent ?? 1000) ? a : b,
    );
    for (const p of cands) if (p !== chosen) p.slot = 'other';
    return chosen.key;
  };
  return { short: pick('short'), weekly: pick('weekly') };
}

export function buildAccount(
  a: AccountInput,
  opts: Required<Pick<BuildOptions, 'thresholds' | 'staleAfterSeconds'>> & { now: Date; poolsPerAccount?: number },
): WidgetAccount {
  const pools = applyParentLimits(
    a.pools.map((p) => buildPool(p, opts.now, opts.thresholds, opts.staleAfterSeconds)),
    opts.thresholds,
  ).sort(poolOrder);
  const slots = assignSlots(pools);
  const known = pools.filter((p) => p.remainingPercent !== null).map((p) => p.remainingPercent as number);
  const lastObservedAt = a.pools.reduce<string | null>((acc, p) => (!acc || p.observedAt > acc ? p.observedAt : acc), null);

  // Tightest of the short/weekly windows (or any windowed percent pool when neither exists).
  const primary = pools.filter((p) => p.key === slots.short || p.key === slots.weekly);
  const fallback = pools.filter((p) => !p.parentKey && p.unit === 'percent' && p.windowKind !== 'none');
  const constraintPool = (primary.length ? primary : fallback).filter((p) => p.effectiveRemainingPercent !== null);
  const binding = constraintPool.length
    ? constraintPool.reduce((x, y) => ((x.effectiveRemainingPercent as number) <= (y.effectiveRemainingPercent as number) ? x : y))
    : null;
  const usablePercent = binding ? binding.effectiveRemainingPercent : null;
  // A window that reset since the last sync still counts: the value is pending, not unobtainable.
  const hasAnyValue = pools.some((p) => p.remainingPercent !== null || p.remaining !== null || p.level === 'unlimited' || p.freshness === 'reset_passed');
  const category: AccountCategory =
    usablePercent !== null ? (usablePercent < opts.thresholds.warn ? 'waiting' : 'available') : hasAnyValue ? 'available' : 'unavailable';

  const toNext = (p: WidgetPool | null | undefined): NextReset | null =>
    p && p.resetsAt && p.resetInSeconds !== null
      ? { key: p.key, label: p.label, slot: p.slot, resetsAt: p.resetsAt, resetInSeconds: p.resetInSeconds }
      : null;
  let nextReset: NextReset | null = null;
  if (category === 'waiting') nextReset = toNext(binding);
  if (!nextReset) {
    const soonest = pools
      .filter((p) => p.slot !== 'other' && p.resetInSeconds !== null && p.resetsAt)
      .sort((x, y) => (x.resetInSeconds as number) - (y.resetInSeconds as number))[0];
    nextReset = toNext(soonest);
  }
  const stale = pools.length > 0 && pools.every((p) => p.freshness === 'stale' || p.freshness === 'reset_passed');

  return {
    id: a.id,
    provider: a.provider,
    providerName: providerName(a.provider),
    service: a.service ?? null,
    serviceName: serviceName(a.provider, a.service),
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
    category,
    usablePercent,
    bindingKey: binding?.key ?? null,
    nextReset,
    slots,
    stale,
    minRemainingPercent: known.length ? Math.min(...known) : null,
    pools: opts.poolsPerAccount ? pools.slice(0, opts.poolsPerAccount) : pools,
  };
}

function providerRank(p: string): number {
  const i = PROVIDER_ORDER.indexOf(p as never);
  return i === -1 ? 99 : i;
}

const CATEGORY_RANK: Record<AccountCategory, number> = { available: 0, waiting: 1, unavailable: 2 };

export function sortAccounts(accounts: WidgetAccount[], mode: SortMode, inputs?: Map<string, AccountInput>): WidgetAccount[] {
  const arr = [...accounts];
  const order = (a: WidgetAccount) => inputs?.get(a.id)?.sortOrder ?? Number.MAX_SAFE_INTEGER;
  const byPriority = (a: WidgetAccount, b: WidgetAccount) =>
    Number(b.favorite) - Number(a.favorite) ||
    order(a) - order(b) ||
    providerRank(a.provider) - providerRank(b.provider) ||
    a.label.localeCompare(b.label);
  const soonest = (a: WidgetAccount) =>
    Math.min(...a.pools.map((p) => p.resetInSeconds ?? Number.MAX_SAFE_INTEGER), Number.MAX_SAFE_INTEGER);
  if (mode === 'board') {
    arr.sort((a, b) => {
      const c = CATEGORY_RANK[a.category] - CATEGORY_RANK[b.category];
      if (c) return c;
      // Within a group the stated order wins; favorites only break ties.
      if (a.category === 'available') return (b.usablePercent ?? -1) - (a.usablePercent ?? -1) || byPriority(a, b);
      if (a.category === 'waiting')
        return (a.nextReset?.resetInSeconds ?? Number.MAX_SAFE_INTEGER) - (b.nextReset?.resetInSeconds ?? Number.MAX_SAFE_INTEGER) || byPriority(a, b);
      return byPriority(a, b);
    });
  } else if (mode === 'remaining') {
    arr.sort((a, b) => {
      const ra = a.usablePercent ?? a.minRemainingPercent ?? 1000;
      const rb = b.usablePercent ?? b.minRemainingPercent ?? 1000;
      return ra - rb || byPriority(a, b);
    });
  } else if (mode === 'reset') {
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
    (a) => a.status !== 'ok' || a.category === 'waiting' || a.pools.some((p) => p.level === 'critical' && p.freshness !== 'reset_passed'),
  ).length;
  return {
    version: 1,
    generatedAt: now.toISOString(),
    thresholds,
    staleAfterSeconds,
    summary: {
      accounts: built.length,
      attention,
      stale: built.filter((a) => a.stale).length,
      devicesOnline: ds.filter((d) => d.state === 'online').length,
      devices: ds.length,
      available: built.filter((a) => a.category === 'available').length,
      waiting: built.filter((a) => a.category === 'waiting').length,
      unavailable: built.filter((a) => a.category === 'unavailable').length,
    },
    devices: ds,
    accounts: sorted,
  };
}
