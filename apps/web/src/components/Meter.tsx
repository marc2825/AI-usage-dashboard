import type { WidgetPool } from '@aiusage/core/view';
import { formatAgo, formatAmount, formatDuration, formatPercent } from '@aiusage/core/format';

const ICON: Record<string, string> = { good: '✓', warn: '!', critical: '✕', unknown: '?', unlimited: '∞' };

export function LevelIcon({ level }: { level: string }) {
  return (
    <span className={`lvl-icon ${level}`} aria-hidden="true">
      {ICON[level] ?? '?'}
    </span>
  );
}

function amountText(p: WidgetPool): string | null {
  if (p.unit === 'percent' || p.unit === 'unknown') return null;
  const unit = p.unit === 'usd' ? '' : ` ${p.unit}`;
  if (p.remaining !== null && p.limit !== null) return `${formatAmount(p.remaining, p.unit)} / ${formatAmount(p.limit, p.unit)}${unit}`;
  if (p.remaining !== null) return `${formatAmount(p.remaining, p.unit)}${unit} left`;
  return null;
}

export function PoolMeter({ pool, now, showSource }: { pool: WidgetPool; now: number; showSource?: boolean }) {
  const pct = pool.remainingPercent;
  const nowDate = new Date(now);
  const reset = pool.resetsAt ? Math.max(0, Math.round((new Date(pool.resetsAt).getTime() - now) / 1000)) : null;
  const stale = pool.freshness === 'stale';
  const amount = amountText(pool);
  const balanceOnly = pct === null && pool.remaining !== null && pool.limit === null && pool.freshness !== 'reset_passed';
  const valueText =
    pool.level === 'unlimited'
      ? 'Unlimited'
      : balanceOnly
        ? `${formatAmount(pool.remaining, pool.unit)}${pool.unit === 'usd' ? '' : ` ${pool.unit}`}`
        : pct === null
          ? pool.freshness === 'reset_passed'
            ? 'Reset'
            : 'Unknown'
          : `${formatPercent(pct)} left`;
  return (
    <div className="pool">
      <div className="pool-label" title={pool.label}>
        {pool.label}
      </div>
      <div className="pool-value num">{valueText}</div>
      {!balanceOnly && (
      <div
        className={`meter ${pool.level}${stale ? ' stale' : ''}`}
        role="meter"
        aria-label={`${pool.label}: ${valueText}`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct ?? undefined}
        aria-valuetext={`${valueText}${stale ? ', stale' : ''}`}
      >
        {pct !== null && <div className="meter-fill" style={{ width: `${Math.max(pct, pct > 0 ? 1.5 : 0)}%` }} />}
      </div>
      )}
      <div className="pool-sub">
        <span className="lvl">
          {balanceOnly ? (
            <span>Balance (no reset)</span>
          ) : (
            <>
              <LevelIcon level={pool.level} />
              {pool.levelText}
              {amount ? <span className="num"> · {amount}</span> : null}
            </>
          )}
        </span>
        <span className="num">
          {pool.freshness === 'reset_passed'
            ? 'Window reset — awaiting new data'
            : reset !== null
              ? `Reset in ${formatDuration(reset)}`
              : pool.resetText
                ? pool.resetText
                : ''}
        </span>
        {(stale || showSource) && (
          <span className="faint" style={{ flexBasis: '100%' }}>
            {stale ? `⚠ Updated ${formatAgo(pool.observedAt, nowDate)}` : `Updated ${formatAgo(pool.observedAt, nowDate)}`}
            {showSource && pool.sourceLabel ? ` · ${pool.sourceLabel}` : ''}
            {showSource ? ` · ${pool.confidence.replace('_', ' ')}` : ''}
          </span>
        )}
      </div>
    </div>
  );
}

export function MiniMeter({ pool, now }: { pool: WidgetPool; now: number }) {
  const pct = pool.remainingPercent;
  const reset = pool.resetsAt ? Math.max(0, Math.round((new Date(pool.resetsAt).getTime() - now) / 1000)) : null;
  return (
    <div className="mini">
      <div className="mini-top">
        <span title={pool.label}>{pool.label}</span>
        <span className="num">
          <LevelIcon level={pool.level} /> {pct === null ? '—' : formatPercent(pct)}
          {reset !== null ? <span className="faint"> · {formatDuration(reset)}</span> : null}
        </span>
      </div>
      <div className={`meter ${pool.level}${pool.freshness === 'stale' ? ' stale' : ''}`} role="meter" aria-label={`${pool.label}: ${pct === null ? 'unknown' : `${Math.round(pct)}% left`}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct ?? undefined}>
        {pct !== null && <div className="meter-fill" style={{ width: `${pct}%` }} />}
      </div>
    </div>
  );
}
