/**
 * Quota math. All functions are pure and treat `null`/`undefined` as "unknown".
 */

export interface QuotaValues {
  used?: number | null;
  limit?: number | null;
  remaining?: number | null;
  usedPercent?: number | null;
  status?: 'ok' | 'unknown' | 'unlimited' | 'unavailable';
}

export interface Thresholds {
  /** remaining% >= good => green */
  good: number;
  /** remaining% >= warn => yellow, below => red */
  warn: number;
}

export const DEFAULT_THRESHOLDS: Thresholds = { good: 50, warn: 20 };

export type Level = 'good' | 'warn' | 'critical' | 'unknown' | 'unlimited';

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Used percent (0..100+), or null when it cannot be determined. */
export function usedPercentOf(q: QuotaValues): number | null {
  if (q.status === 'unlimited') return 0;
  if (isNum(q.usedPercent)) return q.usedPercent;
  if (isNum(q.limit) && q.limit > 0) {
    if (isNum(q.used)) return (q.used / q.limit) * 100;
    if (isNum(q.remaining)) return ((q.limit - q.remaining) / q.limit) * 100;
  }
  return null;
}

/** Remaining percent clamped to 0..100, or null when unknown. 0 means exhausted. */
export function remainingPercentOf(q: QuotaValues): number | null {
  if (q.status === 'unlimited') return 100;
  if (isNum(q.limit) && q.limit > 0 && isNum(q.remaining)) {
    return clamp((q.remaining / q.limit) * 100, 0, 100);
  }
  const used = usedPercentOf(q);
  if (used === null) return null;
  return clamp(100 - used, 0, 100);
}

/** Remaining absolute amount if derivable (same unit as limit), else null. */
export function remainingAmountOf(q: QuotaValues): number | null {
  if (isNum(q.remaining)) return q.remaining;
  if (isNum(q.limit) && isNum(q.used)) return Math.max(0, q.limit - q.used);
  return null;
}

export function levelOf(remainingPercent: number | null, t: Thresholds = DEFAULT_THRESHOLDS, unlimited = false): Level {
  if (unlimited) return 'unlimited';
  if (remainingPercent === null) return 'unknown';
  if (remainingPercent >= t.good) return 'good';
  if (remainingPercent >= t.warn) return 'warn';
  return 'critical';
}

/** Text label so state is never conveyed by color alone. */
export function levelLabel(level: Level, remainingPercent: number | null): string {
  switch (level) {
    case 'unlimited':
      return 'Unlimited';
    case 'unknown':
      return 'Unknown';
    case 'critical':
      return remainingPercent === 0 ? 'Exhausted' : 'Low';
    case 'warn':
      return 'Medium';
    case 'good':
      return 'OK';
  }
}

export type Freshness = 'fresh' | 'stale' | 'reset_passed' | 'unknown';

export interface FreshnessOptions {
  now: Date;
  /** Data older than this is stale. */
  staleAfterSeconds: number;
}

/**
 * Freshness of a single observed value.
 * - reset_passed: the window reset after the observation, so the old usage no longer
 *   describes the account. Callers must not show the old percentage as current.
 * - stale: older than staleAfterSeconds.
 */
export function freshnessOf(
  observedAt: string | Date | null | undefined,
  resetsAt: string | Date | null | undefined,
  opts: FreshnessOptions,
): Freshness {
  if (!observedAt) return 'unknown';
  const obs = new Date(observedAt).getTime();
  if (!Number.isFinite(obs)) return 'unknown';
  const now = opts.now.getTime();
  if (resetsAt) {
    const reset = new Date(resetsAt).getTime();
    if (Number.isFinite(reset) && reset <= now && reset > obs) return 'reset_passed';
  }
  if (now - obs > opts.staleAfterSeconds * 1000) return 'stale';
  return 'fresh';
}

/** Seconds until reset (>= 0) or null. */
export function secondsUntil(resetsAt: string | Date | null | undefined, now: Date): number | null {
  if (!resetsAt) return null;
  const t = new Date(resetsAt).getTime();
  if (!Number.isFinite(t)) return null;
  return Math.max(0, Math.round((t - now.getTime()) / 1000));
}

/** Human-friendly window label from a duration in minutes/seconds. */
export function windowLabelFromSeconds(seconds: number | null | undefined): string | null {
  if (!isNum(seconds) || seconds <= 0) return null;
  const h = seconds / 3600;
  if (Math.abs(h - 24 * 7) < 1) return 'Weekly';
  if (Math.abs(h - 24) < 0.5) return 'Daily';
  if (Math.abs(h - 24 * 30) < 24) return 'Monthly';
  if (h < 24) return `${Number.isInteger(h) ? h : h.toFixed(1)}h`;
  const d = h / 24;
  return `${Number.isInteger(d) ? d : d.toFixed(1)}d`;
}

export function windowKindFromSeconds(seconds: number | null | undefined):
  | 'rolling'
  | 'daily'
  | 'weekly'
  | 'monthly'
  | 'unknown' {
  if (!isNum(seconds) || seconds <= 0) return 'unknown';
  const h = seconds / 3600;
  if (Math.abs(h - 24 * 7) < 1) return 'weekly';
  if (Math.abs(h - 24 * 30) < 24) return 'monthly';
  if (Math.abs(h - 24) < 0.5) return 'daily';
  return 'rolling';
}
