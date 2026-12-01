// Variables used by Scriptable.
// These must be at the very top of the file. Do not edit.
// icon-color: deep-gray; icon-glyph: tachometer-alt;
/*
 * AI Usage — iPhone home screen / lock screen widget for Scriptable.
 * https://scriptable.app (free, no Apple Developer account or Mac needed)
 *
 * 初回設定: Scriptable アプリでこのスクリプトを一度実行し、次を入力します。
 *   1. ダッシュボードの URL（https://…）
 *   2. 読み取り専用のウィジェット用トークン（ダッシュボード → 設定 → ウィジェット用トークン、aiu_wid_ で始まる）
 * どちらも iOS のキーチェーン（Scriptable の Keychain API）に保存され、ファイルには書きません。
 *
 * ウィジェットのパラメータ（長押し → ウィジェットを編集 → Parameter）、任意:
 *   dial                 時計表示（5時間枠の回復を文字盤で。小・中・大）
 *   favorites            お気に入りのアカウントだけ
 *   provider=anthropic   1つのサービスだけ（openai, anthropic, google, xai, …）
 *   sort=board           board（既定: 使える→回復待ち）| priority | remaining | reset
 *   account=<id>         1つのアカウント（ダッシュボードの URL の id）
 *   ";" で組み合わせ可。例: dial;provider=openai
 *
 * ロック画面の円形ウィジェットは常に時計表示です。
 * iOS が更新タイミングを決めます（通常 15〜60 分ごと）。最終更新時刻を常に表示し、
 * 古い値を現在の値として見せることはありません。
 */

const VERSION = '0.2.0';
const KC_URL = 'aiusage.baseUrl';
const KC_TOKEN = 'aiusage.token';
const CACHE_FILE = 'aiusage-widget-cache.json';

// Approximate widget sizes in points (smallest current iPhones, so content fits everywhere).
const SIZES = {
  small: { w: 155, h: 155 },
  medium: { w: 329, h: 155 },
  large: { w: 329, h: 345 },
  extraLarge: { w: 329, h: 345 },
  accessoryRectangular: { w: 157, h: 66 },
  accessoryCircular: { w: 72, h: 72 },
  accessoryInline: { w: 230, h: 20 },
};
const PAD = 12;

// Same palette as the dashboard's dark theme. Color is never the only signal: every
// meter sits next to its number.
const C = {
  bg: '#15171A',
  text: '#E8EBEE',
  sub: '#98A1AB',
  faint: '#6F7882',
  off: '#2F343A',
  hair: '#2B2F35',
  good: '#5DBB8F',
  warn: '#E3B455',
  critical: '#F26D66',
  unknown: '#6F7882',
  unlimited: '#5DBB8F',
  hand: '#FF9F8F',
};
const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'];
const TWELVE_HOURS = 12 * 3600;

// ---------------------------------------------------------------- pure helpers

function parseParams(raw) {
  const out = { sort: 'board', favorites: false, provider: null, account: null, dial: false };
  for (const part of String(raw || '').split(/[;,&]/)) {
    const [k, v] = part.split('=').map((s) => (s || '').trim());
    if (!k) continue;
    const key = k.toLowerCase();
    if (key === 'favorites' || key === 'fav') out.favorites = true;
    else if (key === 'dial' || key === 'clock' || key === '時計') out.dial = true;
    else if (key === 'provider' && v) out.provider = v.toLowerCase();
    else if (key === 'account' && v) out.account = v;
    else if (key === 'sort' && ['board', 'priority', 'remaining', 'reset'].includes(v)) out.sort = v;
  }
  return out;
}

/** "1時間6分", "36分", "2日3時間". */
function fmtDuration(sec) {
  if (sec === null || sec === undefined || !isFinite(sec)) return '';
  const s = Math.max(0, Math.round(sec));
  if (s < 60) return '1分未満';
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return h > 0 ? `${d}日${h}時間` : `${d}日`;
  if (h > 0) return m > 0 ? `${h}時間${m}分` : `${h}時間`;
  return `${m}分`;
}

/** Device-local clock: same day "16:17", within 6 days "土 18:00", else "12/8 18:00". */
function fmtClock(iso, now) {
  if (!iso) return '—';
  const d = new Date(iso);
  const hm = `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
  const day = (x) => Math.round(new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime() / 86400000);
  const diff = day(d) - day(now);
  if (diff === 0) return hm;
  if (diff > 0 && diff < 7) return `${WEEKDAYS[d.getDay()]} ${hm}`;
  return `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
}

function fmtAgo(iso, now) {
  if (!iso) return '未同期';
  const s = (now.getTime() - new Date(iso).getTime()) / 1000;
  if (s < 45) return 'たった今';
  return `${fmtDuration(s)}前`;
}

const isNum = (v) => typeof v === 'number' && isFinite(v);
const effOf = (p) => (isNum(p.effectiveRemainingPercent) ? p.effectiveRemainingPercent : isNum(p.remainingPercent) ? p.remainingPercent : null);

/** Re-evaluate a pool at `now` (the payload may be cached and old). */
function livePool(p, now, staleAfterSeconds) {
  const obs = new Date(p.observedAt).getTime();
  if (p.resetsAt) {
    const r = new Date(p.resetsAt).getTime();
    if (r <= now.getTime() && obs < r) {
      return Object.assign({}, p, {
        remainingPercent: null,
        effectiveRemainingPercent: null,
        remaining: null,
        level: 'unknown',
        freshness: 'reset_passed',
        resetsAt: null,
        resetInSeconds: null,
        levelText: '更新待ち',
      });
    }
  }
  const stale = p.freshness === 'stale' || now.getTime() - obs > (staleAfterSeconds || 1800) * 1000;
  const resetInSeconds = p.resetsAt ? Math.max(0, (new Date(p.resetsAt).getTime() - now.getTime()) / 1000) : null;
  return Object.assign({}, p, { freshness: stale ? 'stale' : p.freshness, resetInSeconds, effectiveRemainingPercent: effOf(p) });
}

/**
 * Re-evaluate an account at `now`. When the window it was waiting for has reset, its
 * value is unknown until the next sync ("awaiting"), never the old low number.
 */
function liveAccount(a, now, staleAfterSeconds) {
  const pools = (a.pools || []).map((p) => livePool(p, now, staleAfterSeconds));
  const slots = a.slots || { short: null, weekly: null };
  const binding = pools.find((p) => p.key === a.bindingKey);
  const awaiting = !!binding && binding.freshness === 'reset_passed';
  // Fallbacks for payloads from older servers without board fields.
  const usable = isNum(a.usablePercent) ? a.usablePercent : isNum(a.minRemainingPercent) ? a.minRemainingPercent : null;
  const category = a.category || (pools.length || usable !== null ? 'available' : 'unavailable');
  let nextReset = null;
  if (a.nextReset) {
    const p = pools.find((x) => x.key === a.nextReset.key);
    if (p && p.resetsAt && p.resetInSeconds !== null) nextReset = Object.assign({}, a.nextReset, { resetsAt: p.resetsAt, resetInSeconds: p.resetInSeconds });
  }
  return Object.assign({}, a, { pools, slots, category, usablePercent: awaiting ? null : usable, awaiting, nextReset });
}

function pctText(p) {
  if (!p) return '—';
  if (p.level === 'unlimited') return '∞';
  const v = effOf(p);
  if (v === null) {
    if (isNum(p.remaining) && !isNum(p.limit)) return `${Math.round(p.remaining * 100) / 100}`;
    return '—';
  }
  return `${Math.round(v)}%`;
}

const CATEGORY_RANK = { available: 0, waiting: 1, unavailable: 2 };

/** Filter/sort accounts for the widget, recomputing time-dependent fields at `now`. */
function selectAccounts(payload, params, now) {
  let accounts = (payload.accounts || []).map((a) => liveAccount(a, now, payload.staleAfterSeconds));
  if (params.account) accounts = accounts.filter((a) => a.id === params.account);
  if (params.provider) accounts = accounts.filter((a) => a.provider === params.provider);
  if (params.favorites) {
    const fav = accounts.filter((a) => a.favorite);
    if (fav.length) accounts = fav;
  }
  const usable = (a) => (isNum(a.usablePercent) ? a.usablePercent : 1000);
  const soonest = (a) => Math.min(9e15, ...a.pools.map((p) => (isNum(p.resetInSeconds) ? p.resetInSeconds : 9e15)));
  if (params.sort === 'remaining') accounts.sort((x, y) => usable(x) - usable(y));
  else if (params.sort === 'reset') accounts.sort((x, y) => soonest(x) - soonest(y));
  else if (params.sort === 'board') {
    // Keep the server's board order but re-check categories (stable sort).
    accounts.sort((x, y) => (CATEGORY_RANK[x.category] || 0) - (CATEGORY_RANK[y.category] || 0));
  }
  return accounts;
}

function slotPool(a, slot) {
  const key = a.slots && a.slots[slot];
  return key ? a.pools.find((p) => p.key === key) || null : null;
}

/** The big number of a row: usable % / recovery time / dash. */
function leadOf(a, now) {
  if (a.category === 'unavailable' || a.awaiting) return { text: '—', unit: '', tone: 'faint', time: false };
  if (a.category === 'waiting' && a.nextReset) return { text: fmtClock(a.nextReset.resetsAt, now), unit: '', tone: 'critical', time: true };
  if (isNum(a.usablePercent)) return { text: String(Math.round(a.usablePercent)), unit: '%', tone: a.category === 'waiting' ? 'critical' : 'text', time: false };
  if (a.pools.some((p) => p.level === 'unlimited')) return { text: '∞', unit: '', tone: 'text', time: false };
  return { text: '—', unit: '', tone: 'faint', time: false };
}

function subOf(a, now) {
  const svc = a.serviceName || a.providerName || a.provider;
  if (a.category === 'unavailable') return a.status === 'ok' ? 'まだ使用量が届いていません' : a.statusText || '取得できません';
  if (a.awaiting) return 'リセット済み・更新待ち';
  if (a.category === 'waiting') return a.nextReset ? `あと${fmtDuration(a.nextReset.resetInSeconds)}で回復` : '回復待ち';
  if (a.status && a.status !== 'ok') return `${svc}・${a.statusText || a.status}`;
  if (a.stale && a.lastObservedAt) return `${svc}・${fmtAgo(a.lastObservedAt, now)}の値`;
  return svc;
}

function extraOf(a, now) {
  if (a.category === 'unavailable') return '';
  const bits = [];
  if (a.nextReset && a.category !== 'waiting') bits.push(`次 ${fmtClock(a.nextReset.resetsAt, now)}`);
  for (const p of a.pools.filter((x) => x.slot === 'other').slice(0, 2)) bits.push(`${p.name || p.label} ${pctText(p)}`);
  return bits.join('・');
}

/**
 * 12-hour dial: an arc from "now" to each account's 5-hour reset within 12 hours.
 * Waiting accounts get a ring first; rings are ordered by reset time (soonest outside).
 */
function dialModel(accounts, now, maxRings) {
  const rings = maxRings || 4;
  const nowDeg = (((now.getHours() % 12) * 60 + now.getMinutes()) / 720) * 360;
  const cands = [];
  for (const a of accounts) {
    if (a.category === 'unavailable') continue;
    const p = slotPool(a, 'short');
    if (!p || !p.resetsAt || !isNum(p.resetInSeconds) || p.resetInSeconds <= 0 || p.resetInSeconds > TWELVE_HOURS) continue;
    cands.push({
      account: a.label,
      critical: a.category === 'waiting' && a.bindingKey === p.key,
      level: p.level,
      remaining: effOf(p),
      resetsAt: p.resetsAt,
      resetInSeconds: p.resetInSeconds,
      clock: fmtClock(p.resetsAt, now),
      startDeg: nowDeg,
      sweepDeg: Math.max(0.5, (p.resetInSeconds / TWELVE_HOURS) * 360),
    });
  }
  cands.sort((x, y) => Number(y.critical) - Number(x.critical) || x.resetInSeconds - y.resetInSeconds);
  const placed = cands.slice(0, rings).sort((x, y) => x.resetInSeconds - y.resetInSeconds).map((c, ring) => Object.assign(c, { ring }));
  const overflow = cands.slice(rings);
  const all = placed.concat(overflow);
  const waiting = all.filter((x) => x.critical).sort((x, y) => x.resetInSeconds - y.resetInSeconds)[0];
  const soonest = all.slice().sort((x, y) => x.resetInSeconds - y.resetInSeconds)[0];
  return { nowDeg, rings, arcs: placed, overflow, next: waiting || soonest || null };
}

/** Upcoming resets for lists beside the dial (waiting first, then soonest). */
function upcomingOf(model) {
  return model.arcs.concat(model.overflow).sort((x, y) => Number(y.critical) - Number(x.critical) || x.resetInSeconds - y.resetInSeconds);
}

/**
 * Decide what fits. Row heights are derived from the font sizes used by the
 * renderer (line height ≈ 1.25 × font size), so the plan and the drawing agree.
 * Tested against every widget size with many accounts and long labels.
 */
const LH = (pt) => pt * 1.25;
const H_FOOTER = LH(9) + 3;
const H_HEADER = LH(12) + 4;
const H_COUNTS = LH(18) + 6;
const H_ROW = Math.max(LH(22), LH(13) + LH(10.5), 11 + 4 + 11) + 7;
const H_ROW_RICH = Math.max(LH(22), LH(13) + LH(10.5) + LH(10), 11 + 4 + 11) + 7;
const H_MORE = LH(9);
const DIAL_LARGE = 132;

function planLayout(family, accounts, params) {
  const size = SIZES[family] || SIZES.medium;
  const inner = size.h - PAD * 2;
  const dial = !!(params && params.dial);
  if (family === 'accessoryCircular') return { mode: 'dial-tiny' };
  if (family === 'accessoryRectangular' || family === 'accessoryInline') return { mode: 'lines', accounts: accounts.filter((a) => a.category !== 'unavailable').slice(0, 3) };
  if (family === 'small') return { mode: dial ? 'dial-small' : 'focus', account: accounts[0] || null };
  if (family === 'medium' && dial) return { mode: 'dial-medium' };
  const rich = family !== 'medium';
  let used = H_FOOTER + (rich ? H_HEADER + H_COUNTS : 0) + (rich && dial ? DIAL_LARGE + 8 : 0);
  const rowH = rich ? H_ROW_RICH : H_ROW;
  const out = [];
  for (const a of accounts) {
    const rest = accounts.length - out.length - 1;
    // Large reserves a line for "ほか n 件"; medium has no room for it.
    if (used + rowH + (rich && rest > 0 ? H_MORE : 0) > inner) break;
    used += rowH;
    out.push(a);
  }
  return { mode: 'rows', rich, dial: rich && dial, accounts: out, hidden: accounts.length - out.length };
}

function clip(s, n) {
  const t = String(s);
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
}

// ---------------------------------------------------------------- rendering (Scriptable APIs)

const col = (hex, alpha) => new Color(hex, alpha === undefined ? 1 : alpha);

function addText(stack, text, size, opts = {}) {
  const t = stack.addText(String(text));
  t.font = opts.weight === 'semibold' ? Font.semiboldSystemFont(size) : opts.weight === 'medium' ? Font.mediumSystemFont(size) : Font.systemFont(size);
  t.textColor = col(C[opts.tone || 'text'] || C.text);
  t.lineLimit = 1;
  t.minimumScaleFactor = opts.shrink || 0.7;
  return t;
}

/** Segmented meter (each segment = 100/n %), drawn as an image. */
function segImage(pct, level, n, segW, segH, gap, stale) {
  const width = n * segW + (n - 1) * gap;
  const ctx = new DrawContext();
  ctx.size = new Size(width, segH);
  ctx.opaque = false;
  ctx.respectScreenScale = true;
  const on = !isNum(pct) || pct <= 0 ? 0 : Math.min(n, Math.max(1, Math.round((pct / 100) * n)));
  for (let i = 0; i < n; i++) {
    const path = new Path();
    path.addRoundedRect(new Rect(i * (segW + gap), 0, segW, segH), 1.5, 1.5);
    ctx.addPath(path);
    ctx.setFillColor(i < on ? col(C[level] || C.unknown, stale ? 0.45 : 1) : col(C.off));
    ctx.fillPath();
  }
  return ctx.getImage();
}

function addSeg(stack, pct, level, n, segW, segH, gap, stale) {
  const width = n * segW + (n - 1) * gap;
  const img = stack.addImage(segImage(pct, level, n, segW, segH, gap, stale));
  img.imageSize = new Size(width, segH);
  return img;
}

function addLead(stack, lead, size) {
  const row = stack.addStack();
  row.layoutHorizontally();
  row.bottomAlignContent();
  addText(row, lead.text, lead.time ? Math.round(size * 0.84) : size, { weight: 'semibold', tone: lead.tone, shrink: 0.6 });
  if (lead.unit) addText(row, lead.unit, Math.round(size * 0.52), { weight: 'medium', tone: lead.tone });
  return row;
}

/** One account row: lead | name + sub (+ extra) | 5h / weekly meters. */
function accountRow(w, a, innerW, rich, now) {
  const row = w.addStack();
  row.layoutHorizontally();
  row.centerAlignContent();
  const leadCol = row.addStack();
  leadCol.size = new Size(58, 0);
  addLead(leadCol, leadOf(a, now), 22);
  leadCol.addSpacer();
  row.addSpacer(8);
  const who = row.addStack();
  who.layoutVertically();
  addText(who, `${a.favorite ? '★ ' : ''}${a.label}`, 13, { weight: 'medium' });
  addText(who, subOf(a, now), 10.5, { tone: a.category === 'waiting' ? 'critical' : 'sub' });
  if (rich) {
    const ex = extraOf(a, now);
    addText(who, ex || ' ', 10, { tone: 'faint' });
  }
  row.addSpacer();
  if (a.category !== 'unavailable') {
    const ms = row.addStack();
    ms.layoutVertically();
    const short = slotPool(a, 'short');
    const weekly = slotPool(a, 'weekly');
    if (short) addSeg(ms, effOf(short), short.level, 10, 5, 11, 2, short.freshness === 'stale');
    else ms.addSpacer(11);
    ms.addSpacer(4);
    if (weekly) addSeg(ms, effOf(weekly), weekly.level, 10, 5, 11, 2, weekly.freshness === 'stale');
    else ms.addSpacer(11);
  }
  w.addSpacer(7);
}

const rad = (deg) => (deg * Math.PI) / 180;

/**
 * Dial image. style: 'small' (center: next reset time), 'tiny' (lock screen, minutes).
 * Arcs are drawn as short line segments (Scriptable paths have no arc primitive).
 */
function dialImage(model, size, style, now) {
  const ctx = new DrawContext();
  ctx.size = new Size(size, size);
  ctx.opaque = false;
  ctx.respectScreenScale = true;
  const tiny = style === 'tiny';
  const c = size / 2;
  const R = size / 2 - (tiny ? 3 : 4);
  const k = R / 190;
  const P = (r, deg) => new Point(c + r * Math.sin(rad(deg)), c - r * Math.cos(rad(deg)));
  const stroke = (points, color, width) => {
    const path = new Path();
    path.addLines(points);
    ctx.addPath(path);
    ctx.setStrokeColor(color);
    ctx.setLineWidth(width);
    ctx.strokePath();
  };
  const dot = (pt, r, color) => {
    ctx.setFillColor(color);
    ctx.fillEllipse(new Rect(pt.x - r, pt.y - r, r * 2, r * 2));
  };
  // Face and hour ticks.
  const face = [];
  for (let d = 0; d <= 360; d += 6) face.push(P(R, d));
  stroke(face, tiny ? col('#FFFFFF', 0.35) : col(C.hair), 1);
  for (let h = 0; h < 12; h++) stroke([P(R - (tiny ? 5 : 10 * k + 3), h * 30), P(R - 1, h * 30)], tiny ? col('#FFFFFF', 0.6) : col(C.sub), tiny ? 1 : 1.2);
  // Arcs.
  const ringR = (ring) => R * (0.86 - ring * (0.32 / Math.max(1, model.rings - 1)));
  for (const a of model.arcs) {
    const r = ringR(a.ring);
    const pts = [];
    const steps = Math.max(2, Math.ceil(a.sweepDeg / 3));
    for (let i = 0; i <= steps; i++) pts.push(P(r, a.startDeg + (a.sweepDeg * i) / steps));
    const color = tiny ? col('#FFFFFF', a.critical ? 1 : 0.55) : col(a.critical ? C.critical : C[a.level] || C.unknown, a.critical ? 1 : 0.85);
    const w = (a.critical ? 9 : 4) * Math.max(k, tiny ? 0.3 : 0.45);
    stroke(pts, color, w);
    dot(pts[0], w / 2, color);
    dot(pts[pts.length - 1], w / 2, color);
  }
  // Hand ("now").
  stroke([P(R * 0.5, model.nowDeg), P(R + (tiny ? 2 : 3), model.nowDeg)], tiny ? col('#FFFFFF') : col(C.hand), tiny ? 1.5 : 2);
  // Center.
  const next = model.next;
  ctx.setTextAlignedCenter();
  if (tiny) {
    let big = '—';
    let small = '';
    if (next) {
      const m = Math.round(next.resetInSeconds / 60);
      if (m < 100) {
        big = String(m);
        small = '分';
      } else {
        big = String(Math.round(next.resetInSeconds / 3600));
        small = '時間';
      }
    }
    ctx.setTextColor(col('#FFFFFF'));
    ctx.setFont(Font.semiboldSystemFont(17));
    ctx.drawTextInRect(big, new Rect(0, c - 14, size, 21));
    ctx.setFont(Font.systemFont(8.5));
    ctx.drawTextInRect(small, new Rect(0, c + 6, size, 11));
  } else {
    ctx.setTextColor(col(C.sub));
    ctx.setFont(Font.systemFont(10));
    ctx.drawTextInRect(next ? (next.critical ? '回復' : '次のリセット') : `${WEEKDAYS[now.getDay()]}曜日`, new Rect(0, c - 22, size, 13));
    ctx.setTextColor(col(C.text));
    ctx.setFont(Font.mediumSystemFont(21));
    ctx.drawTextInRect(next ? next.clock : fmtClock(now, now), new Rect(0, c - 9, size, 26));
  }
  return ctx.getImage();
}

function addDial(stack, model, size, style, now) {
  const img = stack.addImage(dialImage(model, size, style, now));
  img.imageSize = new Size(size, size);
  return img;
}

function upcomingList(stack, model, max) {
  const list = upcomingOf(model).slice(0, max);
  if (!list.length) {
    addText(stack, '12時間以内のリセットなし', 11, { tone: 'sub' });
    return;
  }
  for (const u of list) {
    const r = stack.addStack();
    r.layoutHorizontally();
    r.centerAlignContent();
    const t = r.addStack();
    t.size = new Size(44, 0);
    addText(t, u.clock, 13, { weight: 'medium', tone: u.critical ? 'critical' : 'text' });
    t.addSpacer();
    r.addSpacer(4);
    addText(r, u.account, 12);
    r.addSpacer(6);
    const v = r.addStack();
    v.size = new Size(32, 0);
    v.addSpacer();
    addText(v, isNum(u.remaining) ? `${Math.round(u.remaining)}%` : '—', 11, { tone: u.critical ? 'critical' : 'sub' });
    stack.addSpacer(3);
  }
}

function syncText(payload, now, opts) {
  if (opts.offline) return `オフライン・${fmtClock(opts.cachedAt || payload.generatedAt, now)} の保存データ`;
  const last = (payload.devices || []).reduce((m, d) => (d.lastSeenAt && (!m || d.lastSeenAt > m) ? d.lastSeenAt : m), null);
  return last ? `${fmtClock(last, now)} 同期` : '未同期';
}

function footer(w, left, right) {
  const f = w.addStack();
  f.layoutHorizontally();
  addText(f, left, 9, { tone: 'sub' });
  f.addSpacer();
  if (right) addText(f, right, 9, { tone: 'sub' });
}

function buildWidget(payload, family, opts) {
  const now = opts.now || new Date();
  const params = parseParams(opts.parameter);
  const size = SIZES[family] || SIZES.medium;
  const w = new ListWidget();
  w.backgroundColor = col(C.bg);
  w.setPadding(PAD, PAD, PAD, PAD);
  if (opts.dashboardUrl) w.url = opts.dashboardUrl;
  w.refreshAfterDate = new Date(now.getTime() + 15 * 60 * 1000);

  if (!payload) {
    addText(w, 'AI Usage', 13, { weight: 'semibold' });
    w.addSpacer(4);
    const m = w.addText(opts.message || 'Scriptable でこのスクリプトを実行して設定してください。');
    m.font = Font.systemFont(11);
    m.textColor = col(C.sub);
    return w;
  }

  const accounts = selectAccounts(payload, params, now);
  const plan = planLayout(family, accounts, params);
  const sync = syncText(payload, now, opts);
  const innerW = size.w - PAD * 2;

  if (family === 'accessoryInline') {
    w.setPadding(0, 0, 0, 0);
    const a = plan.accounts[0];
    const waiting = accounts.filter((x) => x.category === 'waiting' && x.nextReset).sort((x, y) => x.nextReset.resetInSeconds - y.nextReset.resetInSeconds)[0];
    if (!a) addText(w, 'AI Usage: データなし', 12);
    else {
      const l = leadOf(a, now);
      addText(w, `AI ${l.text}${l.unit} ${clip(a.label, 12)}${waiting && waiting !== a ? `・回復 ${fmtClock(waiting.nextReset.resetsAt, now)}` : ''}`, 12);
    }
    return w;
  }
  if (family === 'accessoryRectangular') {
    w.setPadding(0, 0, 0, 0);
    for (const a of plan.accounts) {
      const l = leadOf(a, now);
      addText(w, `${l.text}${l.unit} ${clip(a.label, 12)}${a.category === 'waiting' ? ' 回復' : ''}`, 12, { weight: a.category === 'waiting' ? 'semibold' : undefined });
    }
    if (!plan.accounts.length) addText(w, 'AI Usage: データなし', 12);
    return w;
  }
  if (family === 'accessoryCircular') {
    w.setPadding(0, 0, 0, 0);
    w.backgroundColor = col('#000000', 0);
    addDial(w, dialModel(accounts, now, 3), size.w, 'tiny', now);
    return w;
  }

  if (plan.mode === 'focus') {
    const a = plan.account;
    if (!a) {
      addText(w, 'AI Usage', 12, { weight: 'semibold' });
      addText(w, 'アカウントがありません', 11, { tone: 'sub' });
      return w;
    }
    addText(w, a.category === 'waiting' ? 'すべて回復待ち' : a.serviceName || a.providerName || '', 11, { tone: 'sub' });
    addText(w, `${a.favorite ? '★ ' : ''}${a.label}`, 14, { weight: 'medium' });
    w.addSpacer();
    addLead(w, leadOf(a, now), 40);
    w.addSpacer(4);
    if (a.category === 'waiting') {
      addText(w, subOf(a, now), 11, { tone: 'critical' });
    } else {
      const p = a.pools.find((x) => x.key === a.bindingKey);
      addSeg(w, a.usablePercent, p ? p.level : 'unknown', 20, 4, 9, 2, false);
    }
    w.addSpacer(5);
    const waiting = accounts.filter((x) => x.category === 'waiting').length;
    footer(w, waiting ? `回復待ち ${waiting}` : '', sync);
    return w;
  }
  if (plan.mode === 'dial-small') {
    w.setPadding(PAD, PAD, PAD, PAD);
    const row = w.addStack();
    row.layoutHorizontally();
    row.addSpacer();
    addDial(row, dialModel(accounts, now, 4), size.h - PAD * 2, 'small', now);
    row.addSpacer();
    return w;
  }
  if (plan.mode === 'dial-medium') {
    const model = dialModel(accounts, now, 4);
    const row = w.addStack();
    row.layoutHorizontally();
    row.centerAlignContent();
    const d = size.h - PAD * 2;
    addDial(row, model, d, 'small', now);
    row.addSpacer(12);
    const list = row.addStack();
    list.layoutVertically();
    upcomingList(list, model, 5);
    list.addSpacer();
    footer(list, '文字盤は今から12時間', sync);
    return w;
  }

  // Rows (medium / large).
  if (plan.rich) {
    const head = w.addStack();
    head.layoutHorizontally();
    addText(head, 'AI Usage', 12, { weight: 'semibold' });
    head.addSpacer();
    addText(head, sync, 10, { tone: 'sub' });
    w.addSpacer(4);
    const counts = w.addStack();
    counts.layoutHorizontally();
    counts.bottomAlignContent();
    const n = (c) => accounts.filter((a) => a.category === c).length;
    [['available', '使える'], ['waiting', '回復待ち'], ['unavailable', '取得不可']].forEach(([c, label], i) => {
      if (i) counts.addSpacer(12);
      addText(counts, String(n(c)), 18, { weight: 'semibold', tone: c === 'waiting' && n(c) ? 'critical' : 'text' });
      counts.addSpacer(4);
      addText(counts, label, 11, { tone: 'sub' });
    });
    counts.addSpacer();
    w.addSpacer(6);
    if (plan.dial) {
      const model = dialModel(accounts, now, 4);
      const row = w.addStack();
      row.layoutHorizontally();
      row.centerAlignContent();
      addDial(row, model, DIAL_LARGE, 'small', now);
      row.addSpacer(12);
      const list = row.addStack();
      list.layoutVertically();
      upcomingList(list, model, 6);
      w.addSpacer(8);
    }
  }
  for (const a of plan.accounts) accountRow(w, a, innerW, plan.rich, now);
  if (!plan.accounts.length) addText(w, 'アカウントがありません', 11, { tone: 'sub' });
  if (plan.hidden > 0 && plan.rich) addText(w, `ほか ${plan.hidden} 件はダッシュボードで`, 9, { tone: 'sub' });
  w.addSpacer();
  footer(w, '上段 5時間枠・下段 週間枠', plan.rich ? '' : sync);
  return w;
}

// ---------------------------------------------------------------- data & setup (Scriptable APIs)

function cachePath() {
  const fm = FileManager.local();
  return fm.joinPath(fm.documentsDirectory(), CACHE_FILE);
}

function readCache() {
  try {
    const fm = FileManager.local();
    const p = cachePath();
    if (!fm.fileExists(p)) return null;
    return JSON.parse(fm.readString(p));
  } catch (e) {
    return null;
  }
}

function writeCache(payload, now) {
  try {
    FileManager.local().writeString(cachePath(), JSON.stringify({ payload, cachedAt: now.toISOString() }));
  } catch (e) {
    /* ignore */
  }
}

function validBaseUrl(u) {
  return /^https:\/\/[^\s/]+/i.test(u) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?/i.test(u);
}

function getConfig() {
  if (!Keychain.contains(KC_URL) || !Keychain.contains(KC_TOKEN)) return null;
  return { baseUrl: Keychain.get(KC_URL), token: Keychain.get(KC_TOKEN) };
}

async function fetchPayload(cfg, params) {
  const q = ['pools=6', 'limit=30', `sort=${params.sort}`];
  if (params.provider) q.push(`provider=${encodeURIComponent(params.provider)}`);
  const req = new Request(`${cfg.baseUrl.replace(/\/+$/, '')}/api/v1/widget?${q.join('&')}`);
  req.headers = { Authorization: `Bearer ${cfg.token}`, Accept: 'application/json' };
  req.timeoutInterval = 15;
  const body = await req.loadJSON();
  const code = req.response && req.response.statusCode;
  if (code === 401 || code === 403) throw Object.assign(new Error('トークンが拒否されました。アプリでスクリプトを実行して更新してください'), { auth: true });
  if (code && code >= 400) throw new Error(`サーバーエラー ${code}`);
  if (!body || body.version !== 1 || !Array.isArray(body.accounts)) throw new Error('予期しない応答');
  return body;
}

async function setup(existing) {
  const a = new Alert();
  a.title = 'AI Usage ウィジェット';
  a.message = 'ダッシュボードの URL と、読み取り専用のウィジェット用トークン（設定 → ウィジェット用トークン）を入力します。iOS のキーチェーンに保存されます。';
  a.addTextField('https://usage.example.com', existing ? existing.baseUrl : '');
  a.addSecureTextField('aiu_wid_…', '');
  a.addAction('保存');
  a.addCancelAction('キャンセル');
  if ((await a.presentAlert()) === -1) return null;
  const baseUrl = a.textFieldValue(0).trim().replace(/\/+$/, '');
  const token = a.textFieldValue(1).trim() || (existing ? existing.token : '');
  if (!validBaseUrl(baseUrl)) throw new Error('URL は https:// で始めてください');
  if (!/^aiu_wid_[A-Za-z0-9_-]{20,}$/.test(token)) throw new Error('読み取り専用のウィジェット用トークン（aiu_wid_…）を使ってください');
  const cfg = { baseUrl, token };
  await fetchPayload(cfg, parseParams(''));
  Keychain.set(KC_URL, baseUrl);
  Keychain.set(KC_TOKEN, token);
  return cfg;
}

async function load(cfg, params, now) {
  try {
    const payload = await fetchPayload(cfg, params);
    writeCache(payload, now);
    return { payload, offline: false };
  } catch (e) {
    const c = readCache();
    return { payload: c ? c.payload : null, offline: true, cachedAt: c ? c.cachedAt : null, message: e.message };
  }
}

async function main() {
  const family = config.widgetFamily || 'medium';
  const parameter = typeof args !== 'undefined' ? args.widgetParameter : null;
  const params = parseParams(parameter);
  const now = new Date();
  let cfg = getConfig();

  if (config.runsInApp) {
    const menu = new Alert();
    menu.title = 'AI Usage ウィジェット';
    menu.message = cfg ? `${cfg.baseUrl} に接続中` : 'まだ設定されていません。';
    menu.addAction(cfg ? '中サイズをプレビュー' : '設定する');
    if (cfg) {
      menu.addAction('小サイズをプレビュー');
      menu.addAction('大サイズをプレビュー');
      menu.addAction('URL / トークンを変更');
      menu.addDestructiveAction('設定を削除');
    }
    menu.addCancelAction('閉じる');
    const choice = await menu.presentAlert();
    if (choice === -1) return Script.complete();
    if (!cfg || choice === 3) {
      try {
        cfg = await setup(cfg);
      } catch (e) {
        const err = new Alert();
        err.title = '設定に失敗しました';
        err.message = e.message;
        err.addAction('OK');
        await err.presentAlert();
        return Script.complete();
      }
      if (!cfg) return Script.complete();
    }
    if (choice === 4) {
      Keychain.remove(KC_URL);
      Keychain.remove(KC_TOKEN);
      return Script.complete();
    }
    const fam = choice === 1 ? 'small' : choice === 2 ? 'large' : 'medium';
    const r = await load(cfg, params, now);
    const w = buildWidget(r.payload, fam, { now, parameter, dashboardUrl: cfg.baseUrl, offline: r.offline, cachedAt: r.cachedAt, message: r.message });
    if (fam === 'small') await w.presentSmall();
    else if (fam === 'large') await w.presentLarge();
    else await w.presentMedium();
    return Script.complete();
  }

  if (!cfg) {
    Script.setWidget(buildWidget(null, family, { now, message: 'Scriptable で「AI Usage」を実行して設定してください。' }));
    return Script.complete();
  }
  const r = await load(cfg, params, now);
  Script.setWidget(buildWidget(r.payload, family, { now, parameter, dashboardUrl: cfg.baseUrl, offline: r.offline, cachedAt: r.cachedAt, message: r.message }));
  Script.complete();
}

if (typeof globalThis !== 'undefined' && globalThis.__AIUSAGE_TEST__) {
  module.exports = { VERSION, SIZES, PAD, parseParams, fmtDuration, fmtClock, livePool, liveAccount, selectAccounts, leadOf, dialModel, planLayout, buildWidget, fetchPayload, load, main, setup, pctText };
} else {
  await main();
}
