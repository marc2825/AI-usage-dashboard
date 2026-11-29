/**
 * Pure rendering of the widget payload to HTML (strings are escaped).
 * Kept free of Tauri APIs so it can be unit-tested and previewed in a browser.
 */
import type { WidgetAccount, WidgetPayload, WidgetPool } from '@aiusage/core/view';
import { formatAgo, formatAmount, formatDuration, formatPercent } from '@aiusage/core/format';

export function esc(s: unknown): string {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

const ICON: Record<string, string> = { good: '✓', warn: '!', critical: '✕', unknown: '?', unlimited: '∞' };

export interface RenderOptions {
  now: Date;
  compact: boolean;
  /** Max pools per account (compact mode shows fewer). */
  poolsPerAccount?: number;
  source: 'cloud' | 'local';
  fromCache?: boolean;
  error?: string | null;
}

/** Guard against showing pre-reset usage when the payload is older than a reset. */
export function livePool(p: WidgetPool, now: Date): WidgetPool {
  if (p.resetsAt && new Date(p.resetsAt).getTime() <= now.getTime() && new Date(p.observedAt).getTime() < new Date(p.resetsAt).getTime()) {
    return { ...p, remainingPercent: null, usedPercent: null, remaining: null, level: 'unknown', levelText: 'Awaiting update', freshness: 'reset_passed', resetsAt: null, resetInSeconds: null, resetText: 'Reset since last update' };
  }
  const resetInSeconds = p.resetsAt ? Math.max(0, Math.round((new Date(p.resetsAt).getTime() - now.getTime()) / 1000)) : null;
  return { ...p, resetInSeconds };
}

function poolValue(p: WidgetPool): string {
  if (p.level === 'unlimited') return 'Unlimited';
  if (p.remainingPercent !== null) return `${formatPercent(p.remainingPercent)}`;
  if (p.remaining !== null && p.limit === null) return `${formatAmount(p.remaining, p.unit)}${p.unit === 'usd' ? '' : ` ${p.unit}`}`;
  return p.freshness === 'reset_passed' ? 'reset' : '—';
}

export function renderPool(p0: WidgetPool, o: RenderOptions): string {
  const p = livePool(p0, o.now);
  const pct = p.remainingPercent;
  const reset = p.resetInSeconds !== null ? formatDuration(p.resetInSeconds) : p.resetText ? p.resetText : '';
  const stale = p.freshness === 'stale';
  const bar = pct === null && p.remaining !== null && p.limit === null ? '' : `<div class="meter ${p.level}${stale ? ' stale' : ''}" role="meter" aria-label="${esc(p.label)}" aria-valuemin="0" aria-valuemax="100"${pct === null ? '' : ` aria-valuenow="${Math.round(pct)}"`}>${pct === null ? '' : `<div class="fill" style="width:${pct.toFixed(1)}%"></div>`}</div>`;
  return `<div class="pool" title="${esc(`${p.label}: ${p.levelText}${stale ? ` (updated ${formatAgo(p.observedAt, o.now)})` : ''}`)}">
  <div class="pool-top"><span class="pool-label">${esc(p.label)}</span><span class="pool-val"><span class="ic ${p.level}" aria-hidden="true">${ICON[p.level] ?? '?'}</span>${esc(poolValue(p))}</span></div>
  ${bar}
  ${o.compact ? '' : `<div class="pool-sub"><span>${esc(p.levelText)}${stale ? ` · ⚠ ${esc(formatAgo(p.observedAt, o.now))}` : ''}</span><span>${reset ? `↻ ${esc(reset)}` : ''}</span></div>`}
</div>`;
}

export function renderAccount(a: WidgetAccount, o: RenderOptions): string {
  const pools = a.pools.slice(0, o.poolsPerAccount ?? (o.compact ? 2 : 6));
  const status = a.status !== 'ok' ? `<span class="badge" title="${esc(a.errorMessage ?? '')}">${esc(a.statusText)}</span>` : '';
  return `<section class="acct" aria-label="${esc(a.label)}">
  <div class="acct-head"><span class="acct-name">${a.favorite ? '★ ' : ''}${esc(a.label)}</span><span class="acct-plan">${esc(a.plan ?? a.providerName)}</span>${status}</div>
  ${pools.length ? pools.map((p) => renderPool(p, o)).join('') : `<div class="unavail">Usage: unavailable</div>`}
</section>`;
}

export function renderPayload(p: WidgetPayload | null, o: RenderOptions): string {
  if (!p) {
    return `<div class="empty">${o.error ? esc(o.error) : 'No data yet. Open settings to connect.'}</div>`;
  }
  const groups = new Map<string, WidgetAccount[]>();
  for (const a of p.accounts) groups.set(a.providerName, [...(groups.get(a.providerName) ?? []), a]);
  const body = [...groups.entries()]
    .map(([name, accounts]) => `<h2 class="prov">${esc(name)}</h2>${accounts.map((a) => renderAccount(a, o)).join('')}`)
    .join('');
  const devices = p.devices.filter((d) => d.state !== 'online').map((d) => `${d.name}: ${d.state}`);
  const banner = o.error
    ? `<div class="banner warn">⚠ ${esc(o.error)}${o.fromCache ? ` — showing data from ${esc(formatAgo(p.generatedAt, o.now))}` : ''}</div>`
    : devices.length
      ? `<div class="banner">${esc(devices.join(' · '))}</div>`
      : '';
  return `${banner}${body || '<div class="empty">No accounts.</div>'}`;
}

export function footerText(p: WidgetPayload | null, o: { now: Date; source: string }): string {
  if (!p) return o.source;
  const last = p.devices.reduce<string | null>((m, d) => (d.lastSeenAt && (!m || d.lastSeenAt > m) ? d.lastSeenAt : m), null);
  return `${o.source === 'local' ? 'Local' : 'Cloud'} · synced ${last ? formatAgo(last, o.now) : 'never'}`;
}
