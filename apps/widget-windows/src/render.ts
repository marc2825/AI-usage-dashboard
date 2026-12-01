/**
 * Pure rendering of the widget payload to HTML (strings are escaped).
 * Kept free of Tauri APIs so it can be unit-tested and previewed in a browser.
 */
import type { WidgetAccount, WidgetPayload, WidgetPool } from '@aiusage/core/view';
import { buildDial, type DialModel } from '@aiusage/core/dial';
import { formatAgoJa, formatAmount, formatClock, formatDurationJa, formatPercent, weekdayJa } from '@aiusage/core/format';

export function esc(s: unknown): string {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

export type WidgetView = 'list' | 'dial';

export interface RenderOptions {
  now: Date;
  compact: boolean;
  view?: WidgetView;
  source: 'cloud' | 'local';
  fromCache?: boolean;
  error?: string | null;
  /** IANA zone for clock times (tests); defaults to the system zone. */
  timeZone?: string;
}

/** Guard against showing pre-reset usage when the payload is older than a reset. */
export function livePool(p: WidgetPool, now: Date): WidgetPool {
  if (p.resetsAt && new Date(p.resetsAt).getTime() <= now.getTime() && new Date(p.observedAt).getTime() < new Date(p.resetsAt).getTime()) {
    return {
      ...p,
      remainingPercent: null,
      effectiveRemainingPercent: null,
      usedPercent: null,
      remaining: null,
      level: 'unknown',
      levelText: '更新待ち',
      freshness: 'reset_passed',
      resetsAt: null,
      resetInSeconds: null,
      resetText: 'リセット済み・更新待ち',
    };
  }
  const resetInSeconds = p.resetsAt ? Math.max(0, Math.round((new Date(p.resetsAt).getTime() - now.getTime()) / 1000)) : null;
  return { ...p, resetInSeconds };
}

/**
 * Re-evaluates time-dependent fields of a (possibly cached) account at `now`.
 * When the window an account was waiting for has reset, its value is unknown until
 * the next sync, so it is shown as "awaiting update" instead of the old low value.
 */
export function liveAccount(a: WidgetAccount, now: Date): WidgetAccount & { awaiting: boolean } {
  const pools = a.pools.map((p) => livePool(p, now));
  const binding = pools.find((p) => p.key === a.bindingKey);
  const awaiting = !!binding && binding.freshness === 'reset_passed';
  const next = a.nextReset ? pools.find((p) => p.key === a.nextReset!.key) : undefined;
  const nextReset = a.nextReset && next && next.resetInSeconds !== null && next.resetsAt ? { ...a.nextReset, resetInSeconds: next.resetInSeconds } : null;
  return { ...a, pools, nextReset, usablePercent: awaiting ? null : a.usablePercent, awaiting };
}

const poolOf = (a: WidgetAccount, key: string | null) => (key ? a.pools.find((p) => p.key === key) ?? null : null);

function segs(pct: number | null, level: string, n: number, label: string, stale = false): string {
  const on = pct === null || pct <= 0 ? 0 : Math.min(n, Math.max(1, Math.round((pct / 100) * n)));
  let cells = '';
  for (let i = 0; i < n; i++) cells += `<i${i < on ? ' class="on"' : ''}></i>`;
  const valueText = pct === null ? '不明' : `残り ${Math.round(pct)}%`;
  return `<span class="seg ${level}${stale ? ' stale' : ''}" role="meter" aria-label="${esc(label)}" aria-valuemin="0" aria-valuemax="100"${pct === null ? '' : ` aria-valuenow="${Math.round(pct)}"`} aria-valuetext="${esc(valueText)}">${cells}</span>`;
}

function shortValue(p: WidgetPool): string {
  if (p.level === 'unlimited') return '無制限';
  if (p.effectiveRemainingPercent !== null && (p.unit === 'percent' || p.limit !== null)) return formatPercent(p.effectiveRemainingPercent);
  if (p.remaining !== null) return formatAmount(p.remaining, p.unit);
  return '—';
}

function lead(a: ReturnType<typeof liveAccount>, o: RenderOptions): string {
  if (a.category === 'unavailable') return `<span class="lead none">—</span>`;
  if (a.awaiting) return `<span class="lead none">—</span>`;
  if (a.category === 'waiting' && a.nextReset) return `<span class="lead t crit-t">${esc(formatClock(a.nextReset.resetsAt, o.now, o.timeZone))}</span>`;
  if (a.usablePercent !== null) return `<span class="lead${a.category === 'waiting' ? ' crit-t' : ''}">${Math.round(a.usablePercent)}<small>%</small></span>`;
  if (a.pools.some((p) => p.level === 'unlimited')) return `<span class="lead">∞</span>`;
  return `<span class="lead none">—</span>`;
}

function subText(a: ReturnType<typeof liveAccount>, o: RenderOptions): string {
  if (a.category === 'unavailable') return a.status === 'ok' ? 'まだ使用量が届いていません' : a.statusText;
  if (a.awaiting) return 'リセット済み・更新待ち';
  if (a.category === 'waiting') return a.nextReset ? `あと${formatDurationJa(a.nextReset.resetInSeconds)}で回復` : '回復待ち';
  if (a.status !== 'ok') return `${a.serviceName}・${a.statusText}`;
  if (a.stale && a.lastObservedAt) return `${a.serviceName}・${formatAgoJa(a.lastObservedAt, o.now)}の値`;
  return a.serviceName;
}

export function renderAccount(a0: WidgetAccount, o: RenderOptions): string {
  const a = liveAccount(a0, o.now);
  const short = poolOf(a, a.slots.short);
  const weekly = poolOf(a, a.slots.weekly);
  const meter = (p: WidgetPool | null, label: string) =>
    p ? segs(p.effectiveRemainingPercent, p.level, 10, `${a.label} ${label} 残り`, p.freshness === 'stale') : `<span class="seg-gap" aria-hidden="true"></span>`;
  const meters = a.category === 'unavailable' ? '' : `<span class="ms">${meter(short, '5時間枠')}${meter(weekly, '週間枠')}</span>`;
  let extra = '';
  if (!o.compact && a.category !== 'unavailable') {
    const bits: string[] = [];
    if (a.nextReset && a.category !== 'waiting') bits.push(`次 ${formatClock(a.nextReset.resetsAt, o.now, o.timeZone)}`);
    for (const p of a.pools.filter((x) => x.slot === 'other').slice(0, 2)) bits.push(`${p.name} ${shortValue(p)}`);
    if (bits.length) extra = `<span class="ex">${esc(bits.join('・'))}</span>`;
  }
  const title = a.errorMessage ? ` title="${esc(a.errorMessage)}"` : '';
  return `<section class="wr ${a.category}" aria-label="${esc(`${a.label}（${a.serviceName}）`)}"${title}>
  ${lead(a, o)}<span class="who"><b>${a.favorite ? '<span class="star" aria-label="お気に入り">★</span>' : ''}${esc(a.label)}</b><span>${esc(subText(a, o))}</span>${extra}</span>${meters}
</section>`;
}

const rad = (deg: number) => (deg * Math.PI) / 180;

/** Compact 12-hour reset dial (no outside labels) as an SVG string. */
export function renderDialSvg(model: DialModel, size: number): string {
  const R = size / 2 - 6;
  const c = size / 2;
  const k = R / 190;
  const P = (r: number, deg: number) => [c + r * Math.sin(rad(deg)), c - r * Math.cos(rad(deg))] as const;
  const ringR = (ring: number) => R * (0.88 - ring * (0.3 / Math.max(1, model.rings - 1)));
  let out = `<circle class="d-face" cx="${c}" cy="${c}" r="${R}"/>`;
  for (let i = 0; i < 12; i++) {
    const [x1, y1] = P(R - 10 * k - 2, i * 30);
    const [x2, y2] = P(R - 1, i * 30);
    out += `<line class="d-tick" x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}"/>`;
  }
  for (const a of model.arcs) {
    const r = ringR(a.ring);
    const [x0, y0] = P(r, a.startDeg);
    const [x1, y1] = P(r, a.endDeg);
    const sw = (a.critical ? 9 : 4) * Math.max(k, 0.45);
    out += `<path class="d-arc ${a.critical ? 'critical' : a.level}" d="M${x0.toFixed(1)} ${y0.toFixed(1)}A${r.toFixed(1)} ${r.toFixed(1)} 0 ${a.sweepDeg > 180 ? 1 : 0} 1 ${x1.toFixed(1)} ${y1.toFixed(1)}" stroke-width="${sw.toFixed(1)}"><title>${esc(`${a.account}: ${a.clock}`)}</title></path>`;
  }
  const [hx0, hy0] = P(R * 0.5, model.nowDeg);
  const [hx1, hy1] = P(R + 4, model.nowDeg);
  out += `<line class="d-hand" x1="${hx0.toFixed(1)}" y1="${hy0.toFixed(1)}" x2="${hx1.toFixed(1)}" y2="${hy1.toFixed(1)}"/>`;
  const next = model.next;
  out += `<text class="d-c1" x="${c}" y="${(c - 12).toFixed(1)}" text-anchor="middle">${next ? (next.critical ? '回復' : '次のリセット') : weekdayJa(model.now.weekday) + '曜日'}</text>`;
  out += `<text class="d-c2" x="${c}" y="${(c + 12).toFixed(1)}" text-anchor="middle">${esc(next ? next.clock : `${model.now.hours}:${String(model.now.minutes).padStart(2, '0')}`)}</text>`;
  const label = next ? `5時間枠の回復の文字盤。${next.critical ? `${next.account} が ${next.clock} に回復` : `次のリセット ${next.clock}`}` : '5時間枠の回復の文字盤。12時間以内のリセットなし';
  return `<svg class="dial" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" role="img" aria-label="${esc(label)}">${out}</svg>`;
}

export function renderDialView(p: WidgetPayload, o: RenderOptions): string {
  const accounts = p.accounts.map((a) => liveAccount(a, o.now));
  const model = buildDial(accounts, { now: o.now, timeZone: o.timeZone, maxRings: 4 });
  const items = [...model.arcs, ...model.overflow].sort((x, y) => Number(y.critical) - Number(x.critical) || x.resetInSeconds - y.resetInSeconds);
  const list = items
    .slice(0, o.compact ? 3 : 5)
    .map(
      (a) =>
        `<li><span class="t${a.critical ? ' crit-t' : ''}">${esc(a.clock)}</span><span class="nm">${esc(a.account)}</span><span class="in${a.critical ? ' crit-t' : ''}">${formatPercent(a.remainingPercent)}</span></li>`,
    )
    .join('');
  return `<div class="dialview">${renderDialSvg(model, o.compact ? 120 : 150)}<ul class="up">${list || '<li class="none">12時間以内の 5時間枠リセットはありません</li>'}</ul></div>`;
}

export function renderPayload(p: WidgetPayload | null, o: RenderOptions): string {
  if (!p) {
    return `<div class="empty">${o.error ? esc(o.error) : 'まだデータがありません。設定から接続してください。'}</div>`;
  }
  const offline = p.devices.filter((d) => d.state !== 'online').map((d) => `${d.name}: ${d.state === 'late' ? '遅延' : d.state === 'stopped' ? '停止' : d.state === 'never' ? '未同期' : 'オフライン'}`);
  const banner = o.error
    ? `<div class="banner warn">⚠ ${esc(o.error)}${o.fromCache ? ` — ${esc(formatAgoJa(p.generatedAt, o.now))}の保存データ` : ''}</div>`
    : offline.length
      ? `<div class="banner">${esc(offline.join('・'))}</div>`
      : '';
  if (o.view === 'dial') return `${banner}${p.accounts.length ? renderDialView(p, o) : '<div class="empty">アカウントがありません。</div>'}`;
  const body = p.accounts.map((a) => renderAccount(a, o)).join('');
  return `${banner}${body || '<div class="empty">アカウントがありません。</div>'}`;
}

export function footerText(p: WidgetPayload | null, o: { now: Date; source: string; view?: WidgetView; timeZone?: string }): string {
  const src = o.source === 'local' ? 'ローカル' : 'クラウド';
  if (!p) return src;
  const last = p.devices.reduce<string | null>((m, d) => (d.lastSeenAt && (!m || d.lastSeenAt > m) ? d.lastSeenAt : m), null);
  const legend = o.view === 'dial' ? '文字盤は今から12時間' : '上段 5時間枠・下段 週間枠';
  return `${legend}　${src}・${last ? `${formatClock(last, o.now, o.timeZone)} 同期` : '未同期'}`;
}
