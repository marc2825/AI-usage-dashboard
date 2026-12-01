import type { WidgetPool } from '@aiusage/core/view';
import { formatAgoJa, formatAmount, formatDurationJa, formatPercent } from '@aiusage/core/format';

/** Number of lit segments; any value above 0 lights at least one. */
export function litSegments(percent: number | null, n: number): number {
  if (percent === null || percent <= 0) return 0;
  return Math.min(n, Math.max(1, Math.round((percent / 100) * n)));
}

/** Segmented meter (each segment = 100/n %). Text alongside always carries the value. */
export function Segments({
  percent,
  level,
  n = 20,
  small,
  stale,
  label,
}: {
  percent: number | null;
  level: string;
  n?: number;
  small?: boolean;
  stale?: boolean;
  label: string;
}) {
  const on = litSegments(percent, n);
  return (
    <span
      className={`segm ${level}${small ? ' s' : ''}${stale ? ' stale' : ''}`}
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent ?? undefined}
      aria-valuetext={percent === null ? '不明' : `残り ${Math.round(percent)}%${stale ? '（古い値）' : ''}`}
    >
      {Array.from({ length: n }, (_, i) => (
        <i key={i} className={i < on ? 'on' : undefined} />
      ))}
    </span>
  );
}

/** Value for a pool that is not a plain percentage (credits, balances). */
export function amountText(p: WidgetPool): string | null {
  if (p.level === 'unlimited') return '無制限';
  if (p.remaining === null) return null;
  const unit = p.unit === 'usd' || p.unit === 'percent' || p.unit === 'unknown' ? '' : ` ${p.unit === 'credits' ? '' : p.unit}`;
  if (p.limit !== null && p.unit !== 'percent') return `${formatAmount(p.remaining, p.unit)} / ${formatAmount(p.limit, p.unit)}${unit}`;
  return `${formatAmount(p.remaining, p.unit)}${unit}`.trim();
}

/** Short value for compact places: "19%", "112.5", "無制限", "—". */
export function shortValue(p: WidgetPool): string {
  if (p.level === 'unlimited') return '無制限';
  if (p.effectiveRemainingPercent !== null && (p.unit === 'percent' || p.limit !== null)) return formatPercent(p.effectiveRemainingPercent);
  const a = amountText(p);
  return a ?? (p.effectiveRemainingPercent !== null ? formatPercent(p.effectiveRemainingPercent) : '—');
}

const pct = (v: number | null) => (v === null ? '—' : String(Math.round(v)));

/** One pool with meter, value and reset/freshness/source notes. */
export function PoolDetail({ p, now, clock }: { p: WidgetPool; now: Date; clock: (iso: string | null) => string }) {
  const v = p.effectiveRemainingPercent;
  const isPct = p.unit === 'percent' || p.limit !== null;
  const meta: string[] = [];
  if (p.freshness === 'reset_passed') meta.push('リセット済み・新しい値を待っています');
  else if (p.resetsAt && p.resetInSeconds !== null) meta.push(`${clock(p.resetsAt)} にリセット（あと${formatDurationJa(p.resetInSeconds)}）`);
  else if (p.resetText) meta.push(p.resetText);
  else if (p.windowKind === 'none') meta.push('リセットなし');
  if (p.limitedBy) meta.push(`${p.limitedBy}の残りが上限（この枠だけなら ${pct(p.remainingPercent)}%）`);
  if (!isPct) {
    const amt = amountText(p);
    if (amt && p.limit !== null) meta.push(amt);
  }
  meta.push(`${formatAgoJa(p.observedAt, now)}に取得${p.freshness === 'stale' ? '（古い値）' : ''}`);
  if (p.confidence !== 'official') meta.push(p.confidence === 'estimated' ? '推定値' : p.confidence === 'manual' ? '手入力' : '非公式の取得方法');
  return (
    <div className="dpool">
      <span className="nm" title={p.label}>
        {p.name}
      </span>
      {isPct ? <Segments percent={v} level={p.level} stale={p.freshness === 'stale'} label={`${p.name} 残り`} /> : <span />}
      <span className={`val n${p.level === 'critical' ? ' crit-t' : ''}`}>{isPct ? (v === null ? '—' : `${Math.round(v)}%`) : shortValue(p)}</span>
      <span className="meta">{meta.join('・')}</span>
    </div>
  );
}

