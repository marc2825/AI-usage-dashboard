// Variables used by Scriptable.
// These must be at the very top of the file. Do not edit.
// icon-color: deep-gray; icon-glyph: tachometer-alt;
/*
 * AI Usage — iPhone home screen / lock screen widget for Scriptable.
 * https://scriptable.app (free, no Apple Developer account or Mac needed)
 *
 * Setup: run this script once inside the Scriptable app. It asks for
 *   1. your dashboard URL (https://…)
 *   2. a READ-ONLY widget token (Dashboard → Settings → Widget tokens, starts with aiu_wid_)
 * Both are stored in the iOS Keychain (Scriptable's Keychain API), never in the file.
 *
 * Widget parameter (long-press widget → Edit Widget → Parameter), optional, e.g.:
 *   favorites            only favorite accounts
 *   provider=anthropic   only one provider (openai, anthropic, google, xai, …)
 *   sort=remaining       priority (default) | remaining | reset
 *   account=<id>         a single account id (from the dashboard URL)
 *   Combine with ";", e.g.  provider=openai;sort=reset
 *
 * iOS decides when widgets refresh (typically every 15–60 min). The widget always
 * shows when the data was last updated; nothing is shown as current if it is not.
 */

const VERSION = '0.1.0';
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

// Status palette (same as the dashboard). Color is never the only signal: every row
// also shows the number and an icon.
const PALETTE = {
  good: '#0aac23',
  warn: '#fbb315',
  critical: '#dc3c3d',
  unknown: '#8a8f98',
  unlimited: '#8a8f98',
};
const ICON = { good: '✓', warn: '!', critical: '✕', unknown: '?', unlimited: '∞' };

// ---------------------------------------------------------------- pure helpers

function parseParams(raw) {
  const out = { sort: 'priority', favorites: false, provider: null, account: null };
  for (const part of String(raw || '').split(/[;,&]/)) {
    const [k, v] = part.split('=').map((s) => (s || '').trim());
    if (!k) continue;
    const key = k.toLowerCase();
    if (key === 'favorites' || key === 'fav') out.favorites = true;
    else if (key === 'provider' && v) out.provider = v.toLowerCase();
    else if (key === 'account' && v) out.account = v;
    else if (key === 'sort' && ['priority', 'remaining', 'reset'].includes(v)) out.sort = v;
  }
  return out;
}

function fmtDuration(sec) {
  if (sec === null || sec === undefined || !isFinite(sec)) return '';
  const s = Math.max(0, Math.round(sec));
  if (s < 60) return '<1m';
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return h > 0 ? `${d}d ${h}h` : `${d}d`;
  if (h > 0) return m > 0 ? `${h}h ${m}m` : `${h}h`;
  return `${m}m`;
}

function fmtTime(date) {
  const d = new Date(date);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function fmtAgo(iso, now) {
  if (!iso) return 'never';
  const s = (now.getTime() - new Date(iso).getTime()) / 1000;
  if (s < 60) return 'now';
  return `${fmtDuration(s)} ago`;
}

/** Re-evaluate a pool at `now` (the payload may be cached and old). */
function livePool(p, now, staleAfterSeconds) {
  const obs = new Date(p.observedAt).getTime();
  if (p.resetsAt) {
    const r = new Date(p.resetsAt).getTime();
    if (r <= now.getTime() && obs < r) {
      return Object.assign({}, p, { remainingPercent: null, level: 'unknown', freshness: 'reset_passed', resetInSeconds: null, levelText: 'Awaiting update' });
    }
  }
  const stale = p.freshness === 'stale' || now.getTime() - obs > (staleAfterSeconds || 1800) * 1000;
  const resetInSeconds = p.resetsAt ? Math.max(0, (new Date(p.resetsAt).getTime() - now.getTime()) / 1000) : null;
  return Object.assign({}, p, { freshness: stale ? 'stale' : p.freshness, resetInSeconds });
}

function pctText(p) {
  if (p.level === 'unlimited') return '∞';
  if (p.remainingPercent === null || p.remainingPercent === undefined) {
    if (p.remaining !== null && p.remaining !== undefined && (p.limit === null || p.limit === undefined)) return `${Math.round(p.remaining * 100) / 100}`;
    return '—';
  }
  return `${Math.round(p.remainingPercent)}%`;
}

/** Filter/sort accounts for the widget, recomputing freshness at `now`. */
function selectAccounts(payload, params, now) {
  let accounts = (payload.accounts || []).map((a) =>
    Object.assign({}, a, { pools: (a.pools || []).map((p) => livePool(p, now, payload.staleAfterSeconds)) }),
  );
  if (params.account) accounts = accounts.filter((a) => a.id === params.account);
  if (params.provider) accounts = accounts.filter((a) => a.provider === params.provider);
  if (params.favorites) {
    const fav = accounts.filter((a) => a.favorite);
    if (fav.length) accounts = fav;
  }
  const minRem = (a) => Math.min(1000, ...a.pools.map((p) => (p.remainingPercent === null || p.remainingPercent === undefined ? 1000 : p.remainingPercent)));
  const soonest = (a) => Math.min(9e15, ...a.pools.map((p) => (p.resetInSeconds === null || p.resetInSeconds === undefined ? 9e15 : p.resetInSeconds)));
  if (params.sort === 'remaining') accounts.sort((x, y) => minRem(x) - minRem(y));
  else if (params.sort === 'reset') accounts.sort((x, y) => soonest(x) - soonest(y));
  // 'priority' keeps the server order (favorites, user order, provider)
  return accounts;
}

/** Flat list of the most important pools (for small / lock screen widgets). */
function topPools(accounts, n) {
  const rows = [];
  for (const a of accounts) for (const p of a.pools) if (!p.parentKey) rows.push({ a, p });
  // Critical pools first (anything nearly exhausted), then favorites, then warnings, then the rest.
  const tier = (r) => (r.p.level === 'critical' ? 0 : r.a.favorite ? 1 : r.p.level === 'warn' ? 2 : 3);
  const rem = (r) => (r.p.remainingPercent === null || r.p.remainingPercent === undefined ? 500 : r.p.remainingPercent);
  rows.sort((x, y) => tier(x) - tier(y) || rem(x) - rem(y));
  return rows.slice(0, n);
}

/**
 * Decide what fits. Row heights are derived from the font sizes used by the
 * renderer (line height ≈ 1.25 × font size), so the plan and the drawing agree.
 * Tested against every widget size with many accounts and long labels.
 */
const LH = (pt) => pt * 1.25;
const H_HEADER = LH(12) + 4;
const H_FOOTER = LH(9);
const H_SMALL_ROW = LH(11) + 2 + 5 + 2 + 3;
const H_MED_ROW = Math.max(LH(11), LH(10) + 2 + 4) + 5;
const H_MED_ROW_EMPTY = Math.max(LH(11), LH(10)) + 5;
const H_LARGE_ROW = Math.max(LH(11) + LH(9), LH(10) + 2 + 4 + 2 + LH(9)) + 6;
const H_LARGE_ROW_EMPTY = Math.max(LH(11) + LH(9), LH(10)) + 6;

function planLayout(family, accounts) {
  const size = SIZES[family] || SIZES.medium;
  const inner = size.h - PAD * 2;
  if (family === 'small') {
    const n = Math.max(1, Math.floor((inner - H_HEADER) / H_SMALL_ROW));
    return { mode: 'pools', rows: topPools(accounts, n) };
  }
  if (family === 'accessoryRectangular') return { mode: 'pools', rows: topPools(accounts, 3) };
  if (family === 'accessoryCircular' || family === 'accessoryInline') return { mode: 'pools', rows: topPools(accounts, 1) };
  const rich = family !== 'medium';
  let used = H_HEADER + H_FOOTER;
  const out = [];
  for (const a of accounts) {
    const pools = a.pools.filter((p) => !p.parentKey).slice(0, 2);
    const h = pools.length ? (rich ? H_LARGE_ROW : H_MED_ROW) : rich ? H_LARGE_ROW_EMPTY : H_MED_ROW_EMPTY;
    if (used + h > inner) break;
    used += h;
    out.push(Object.assign({}, a, { pools }));
  }
  return { mode: 'accounts', rich, accounts: out, hidden: accounts.length - out.length };
}

function clip(s, n) {
  const t = String(s);
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
}

function shortName(a) {
  return clip(a.label, 14);
}

// ---------------------------------------------------------------- rendering (Scriptable APIs)

function col(hex) {
  return new Color(hex);
}
const TEXT = () => Color.dynamic(new Color('#191919'), new Color('#efefef'));
const TEXT2 = () => Color.dynamic(new Color('#5f6368'), new Color('#a8abb2'));
const BG = () => Color.dynamic(new Color('#ffffff'), new Color('#191919'));
const TRACK = () => Color.dynamic(new Color('#e3e6eb'), new Color('#2e3035'));

function barImage(width, pct, level) {
  const h = 5;
  const ctx = new DrawContext();
  ctx.size = new Size(width, h);
  ctx.opaque = false;
  ctx.respectScreenScale = true;
  const track = new Path();
  track.addRoundedRect(new Rect(0, 0, width, h), h / 2, h / 2);
  ctx.addPath(track);
  ctx.setFillColor(new Color('#8a8f98', 0.25));
  ctx.fillPath();
  if (pct !== null && pct !== undefined && pct > 0) {
    const w = Math.max(h, (width * Math.min(100, pct)) / 100);
    const fill = new Path();
    fill.addRoundedRect(new Rect(0, 0, w, h), h / 2, h / 2);
    ctx.addPath(fill);
    ctx.setFillColor(col(PALETTE[level] || PALETTE.unknown));
    ctx.fillPath();
  }
  return ctx.getImage();
}

function addText(stack, text, size, opts = {}) {
  const t = stack.addText(String(text));
  t.font = opts.bold ? Font.semiboldSystemFont(size) : Font.systemFont(size);
  t.textColor = opts.color || TEXT();
  t.lineLimit = 1;
  t.minimumScaleFactor = 0.7;
  return t;
}

function addHeader(w, payload, status) {
  const row = w.addStack();
  row.layoutHorizontally();
  row.centerAlignContent();
  addText(row, 'AI Usage', 12, { bold: true });
  row.addSpacer();
  addText(row, status, 10, { color: TEXT2() });
  w.addSpacer(4);
}

function subText(p, now) {
  if (p.freshness === 'reset_passed') return 'reset · awaiting update';
  if (p.freshness === 'stale') return `⚠ ${fmtAgo(p.observedAt, now)}`;
  if (p.resetInSeconds !== null && p.resetInSeconds !== undefined) return `↻ ${fmtDuration(p.resetInSeconds)}`;
  return '';
}

/** Small widget row: "✓ 82%  <account> · <pool>" + bar (the value never truncates). */
function poolRow(stack, label, p, width) {
  const top = stack.addStack();
  top.layoutHorizontally();
  addText(top, `${ICON[p.level] || '?'} ${pctText(p)}`, 11, { bold: true });
  top.addSpacer(5);
  addText(top, label, 11, { color: TEXT2() });
  top.addSpacer();
  stack.addSpacer(2);
  const img = stack.addImage(barImage(width, p.remainingPercent, p.level));
  img.imageSize = new Size(width, 5);
  stack.addSpacer(2);
}

/** Medium/large row: name column + up to two pool columns. */
function accountRow(w, a, innerW, rich, now) {
  const row = w.addStack();
  row.layoutHorizontally();
  row.topAlignContent();
  const nameW = Math.floor(innerW * 0.3);
  const nameCol = row.addStack();
  nameCol.layoutVertically();
  nameCol.size = new Size(nameW, 0);
  addText(nameCol, `${a.favorite ? '★ ' : ''}${a.label}`, 11, { bold: true });
  if (rich) addText(nameCol, a.status !== 'ok' ? a.statusText || a.status : a.plan || ' ', 9, { color: TEXT2() });
  row.addSpacer(8);
  if (!a.pools.length) {
    addText(row, a.status !== 'ok' ? a.statusText || a.status : 'Usage: unavailable', 10, { color: TEXT2() });
    row.addSpacer();
    return;
  }
  const poolsW = innerW - nameW - 8;
  const colW = Math.floor((poolsW - 8 * (a.pools.length - 1)) / a.pools.length);
  a.pools.forEach((p, i) => {
    if (i > 0) row.addSpacer(8);
    const c = row.addStack();
    c.layoutVertically();
    const top = c.addStack();
    top.layoutHorizontally();
    addText(top, p.label, 10, { color: TEXT2() });
    top.addSpacer();
    addText(top, `${ICON[p.level] || '?'} ${pctText(p)}`, 10, { bold: true });
    c.addSpacer(2);
    const img = c.addImage(barImage(colW, p.remainingPercent, p.level));
    img.imageSize = new Size(colW, 4);
    if (rich) {
      c.addSpacer(2);
      addText(c, subText(p, now) || ' ', 9, { color: TEXT2() });
    }
  });
}

function buildWidget(payload, family, opts) {
  const now = opts.now || new Date();
  const params = parseParams(opts.parameter);
  const size = SIZES[family] || SIZES.medium;
  const w = new ListWidget();
  w.backgroundColor = BG();
  w.setPadding(PAD, PAD, PAD, PAD);
  if (opts.dashboardUrl) w.url = opts.dashboardUrl;
  w.refreshAfterDate = new Date(now.getTime() + 15 * 60 * 1000);

  if (!payload) {
    addText(w, 'AI Usage', 13, { bold: true });
    w.addSpacer(4);
    const m = w.addText(opts.message || 'Open Scriptable and run this script to set up.');
    m.font = Font.systemFont(11);
    m.textColor = TEXT2();
    return w;
  }

  const accounts = selectAccounts(payload, params, now);
  const plan = planLayout(family, accounts);
  const lastSync = (payload.devices || []).reduce((m, d) => (d.lastSeenAt && (!m || d.lastSeenAt > m) ? d.lastSeenAt : m), null);
  const status = opts.offline ? `offline · ${fmtTime(opts.cachedAt || payload.generatedAt)}` : lastSync ? `synced ${fmtAgo(lastSync, now)}` : 'not synced';

  if (family === 'accessoryInline') {
    const r = plan.rows[0];
    w.setPadding(0, 0, 0, 0);
    addText(w, r ? `AI ${pctText(r.p)} · ${shortName(r.a)} ${r.p.label}` : 'AI Usage: no data', 12);
    return w;
  }
  if (family === 'accessoryCircular') {
    const r = plan.rows[0];
    w.setPadding(4, 4, 4, 4);
    addText(w, r ? pctText(r.p) : '—', 16, { bold: true });
    addText(w, r ? r.p.label : 'AI', 9, { color: TEXT2() });
    return w;
  }
  if (family === 'accessoryRectangular') {
    w.setPadding(0, 0, 0, 0);
    for (const r of plan.rows) addText(w, `${ICON[r.p.level] || '?'} ${pctText(r.p)} ${shortName(r.a)} · ${r.p.label}`, 12);
    if (!plan.rows.length) addText(w, 'AI Usage: no data', 12);
    return w;
  }

  addHeader(w, payload, status);
  const innerW = size.w - PAD * 2;

  if (plan.mode === 'pools') {
    for (const r of plan.rows) {
      const st = w.addStack();
      st.layoutVertically();
      // ~15 characters fit next to the value at 11pt in the smallest widget.
      poolRow(st, clip(`${clip(r.a.label, 9)} · ${r.p.label}`, 16), r.p, innerW);
      w.addSpacer(3);
    }
    if (!plan.rows.length) addText(w, accounts.length ? 'Usage: unavailable' : 'No accounts', 11, { color: TEXT2() });
  } else {
    for (const a of plan.accounts) {
      accountRow(w, a, innerW, plan.rich, now);
      w.addSpacer(plan.rich ? 6 : 5);
    }
    if (!plan.accounts.length) addText(w, 'No accounts', 11, { color: TEXT2() });
    if (plan.hidden > 0) addText(w, `+${plan.hidden} more in the dashboard`, 9, { color: TEXT2() });
  }
  w.addSpacer();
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
  const q = ['pools=3', 'limit=30', `sort=${params.sort}`];
  if (params.provider) q.push(`provider=${encodeURIComponent(params.provider)}`);
  const req = new Request(`${cfg.baseUrl.replace(/\/+$/, '')}/api/v1/widget?${q.join('&')}`);
  req.headers = { Authorization: `Bearer ${cfg.token}`, Accept: 'application/json' };
  req.timeoutInterval = 15;
  const body = await req.loadJSON();
  const code = req.response && req.response.statusCode;
  if (code === 401 || code === 403) throw Object.assign(new Error('Token rejected — run the script in the app to update it'), { auth: true });
  if (code && code >= 400) throw new Error(`Server error ${code}`);
  if (!body || body.version !== 1 || !Array.isArray(body.accounts)) throw new Error('Unexpected response');
  return body;
}

async function setup(existing) {
  const a = new Alert();
  a.title = 'AI Usage widget';
  a.message = 'Dashboard URL and a READ-ONLY widget token (Settings → Widget tokens). Stored in the iOS Keychain.';
  a.addTextField('https://usage.example.com', existing ? existing.baseUrl : '');
  a.addSecureTextField('aiu_wid_…', '');
  a.addAction('Save');
  a.addCancelAction('Cancel');
  if ((await a.presentAlert()) === -1) return null;
  const baseUrl = a.textFieldValue(0).trim().replace(/\/+$/, '');
  const token = a.textFieldValue(1).trim() || (existing ? existing.token : '');
  if (!validBaseUrl(baseUrl)) throw new Error('The URL must start with https://');
  if (!/^aiu_wid_[A-Za-z0-9_-]{20,}$/.test(token)) throw new Error('Use a read-only widget token (aiu_wid_…)');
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
    menu.title = 'AI Usage widget';
    menu.message = cfg ? `Connected to ${cfg.baseUrl}` : 'Not set up yet.';
    menu.addAction(cfg ? 'Preview medium' : 'Set up');
    if (cfg) {
      menu.addAction('Preview small');
      menu.addAction('Preview large');
      menu.addAction('Change URL / token');
      menu.addDestructiveAction('Remove settings');
    }
    menu.addCancelAction('Close');
    const choice = await menu.presentAlert();
    if (choice === -1) return Script.complete();
    if (!cfg || choice === 3) {
      try {
        cfg = await setup(cfg);
      } catch (e) {
        const err = new Alert();
        err.title = 'Setup failed';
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
    Script.setWidget(buildWidget(null, family, { now, message: 'Open Scriptable and run “AI Usage” to set up.' }));
    return Script.complete();
  }
  const r = await load(cfg, params, now);
  Script.setWidget(buildWidget(r.payload, family, { now, parameter, dashboardUrl: cfg.baseUrl, offline: r.offline, cachedAt: r.cachedAt, message: r.message }));
  Script.complete();
}

if (typeof globalThis !== 'undefined' && globalThis.__AIUSAGE_TEST__) {
  module.exports = { VERSION, SIZES, PAD, parseParams, fmtDuration, livePool, selectAccounts, topPools, planLayout, buildWidget, fetchPayload, load, main, setup, pctText };
} else {
  await main();
}
