import { describe, expect, it } from 'vitest';
import { buildWidgetPayload, type AccountInput } from '@aiusage/core/view';
import { images, loadScript, measure, texts } from './mock-runtime.mjs';

const now = new Date();
const at = new Date(now.getTime() - 3 * 60_000).toISOString();
const inH = (h: number) => new Date(now.getTime() + h * 3600_000).toISOString();

function pool(key: string, label: string, usedPercent: number | null, resetH = 2, extra: Record<string, unknown> = {}) {
  return {
    key,
    label,
    unit: 'percent' as const,
    windowKind: 'rolling' as const,
    windowSeconds: 5 * 3600,
    usedPercent,
    status: usedPercent === null ? ('unknown' as const) : ('ok' as const),
    resetsAt: inH(resetH),
    observedAt: at,
    confidence: 'official' as const,
    ...extra,
  };
}
const weekly = { windowKind: 'weekly', windowSeconds: 7 * 86400 };

function payload(n = 6, longLabels = false) {
  const providers = ['openai', 'anthropic', 'google', 'xai'];
  const accounts: AccountInput[] = Array.from({ length: n }, (_, i) => ({
    id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
    provider: providers[i % providers.length]!,
    service: ['codex', 'claude', 'antigravity', 'grok'][i % 4]!,
    label: longLabels ? `A very long account name number ${i} that keeps going` : `Account ${String.fromCharCode(65 + i)}`,
    plan: i % 2 ? 'Max' : 'Plus',
    status: i === 3 ? 'auth_required' : 'ok',
    favorite: i === 2,
    pools:
      i === 3
        ? []
        : [
            pool('session', 'Session (5h)', (i * 17) % 100, 1 + i),
            pool('weekly', 'Weekly (all models)', (i * 29) % 100, 40, weekly),
            pool('weekly_fable', 'Weekly (Fable)', 10, 40, { ...weekly, parentKey: 'weekly', models: ['Fable'] }),
          ],
  }));
  return buildWidgetPayload(accounts, [{ id: 'd', name: 'PC', lastSeenAt: at, intervalSeconds: 900 }], { now, sort: 'board' });
}

const FAMILIES = ['small', 'medium', 'large', 'accessoryRectangular', 'accessoryCircular', 'accessoryInline'] as const;

describe('layout fits every widget size', () => {
  for (const family of FAMILIES) {
    for (const parameter of ['', 'dial']) {
      if (parameter && !['small', 'medium', 'large'].includes(family)) continue;
      for (const [n, long] of [
        [1, false],
        [6, false],
        [30, true],
      ] as const) {
        it(`${family}${parameter ? ' (dial)' : ''} with ${n} account(s)${long ? ', long labels' : ''}`, async () => {
          const { api } = await loadScript();
          const w = api.buildWidget(payload(n, long), family, { now, parameter });
          const size = api.SIZES[family];
          const m = measure(w);
          expect(m.h + w.padding.t + w.padding.b).toBeLessThanOrEqual(size.h);
          for (const img of images(w)) expect(img.imageSize.width).toBeLessThanOrEqual(size.w - w.padding.l - w.padding.r);
          // every text is single-line and may shrink rather than overflow
          const all: any[] = [];
          (function walk(x: any) {
            if (x.type === 'text') all.push(x);
            for (const c of x.children ?? []) walk(c);
          })(w);
          expect(all.every((t) => t.lineLimit === 1)).toBe(true);
        });
      }
    }
  }
});

describe('content', () => {
  it('small focuses on the most usable account with its number and a 20-segment meter', async () => {
    const { api } = await loadScript();
    const p = payload(6);
    const w = api.buildWidget(p, 'small', { now });
    const t = texts(w);
    const top = p.accounts[0]!;
    expect(top.category).toBe('available');
    expect(t).toContain(top.label);
    expect(t).toContain(String(Math.round(top.usablePercent!)));
    expect(t).toContain('%');
    const seg = images(w)[0]!.image.ops.filter((o: any) => o.op === 'rect');
    expect(seg).toHaveLength(20);
    expect(t.some((x: string) => /^回復待ち \d+$/.test(x))).toBe(true);
    expect(w.refreshAfterDate.getTime()).toBeGreaterThan(now.getTime());
  });

  it('medium/large list accounts in board order with lead values and a "more" hint', async () => {
    const { api } = await loadScript();
    const large = texts(api.buildWidget(payload(30), 'large', { now }));
    expect(large.some((x: string) => /^ほか \d+ 件はダッシュボードで$/.test(x))).toBe(true);
    expect(large).toContain('使える');
    expect(large).toContain('回復待ち');
    const six = payload(6);
    const big = texts(api.buildWidget(payload(4), 'large', { now }));
    expect(big).toContain('要サインイン'); // account without data → unavailable with its status
    const medium = texts(api.buildWidget(six, 'medium', { now }));
    const names = medium.filter((x: string) => /^(★ )?Account [A-Z]$/.test(x));
    expect(names.length).toBe(3);
    expect(names[0]!.replace('★ ', '')).toBe(six.accounts[0]!.label);
    expect(medium).toContain('上段 5時間枠・下段 週間枠');
  });

  it('waiting accounts lead with their recovery time', async () => {
    const { api } = await loadScript();
    const p = payload(6);
    const waiting = p.accounts.find((a) => a.category === 'waiting')!;
    const sel = api.selectAccounts(p, api.parseParams(''), now);
    const lead = api.leadOf(sel.find((a: any) => a.id === waiting.id), now);
    expect(lead.time).toBe(true);
    expect(lead.tone).toBe('critical');
    expect(lead.text).toBe(api.fmtClock(waiting.nextReset!.resetsAt, now));
  });

  it('nested pools are shown with their effective value, never as their own rows', async () => {
    const { api } = await loadScript();
    const t = texts(api.buildWidget(payload(3), 'large', { now }));
    expect(t.some((x: string) => /Fable \d+%/.test(x))).toBe(true);
    expect(t.filter((x: string) => x.startsWith('Fable')).length).toBe(0);
  });

  it('keeps unknown separate from zero in meters', async () => {
    const { api } = await loadScript();
    const p = payload(1);
    const s = p.accounts[0]!.pools.find((x) => x.key === 'session')!;
    s.remainingPercent = 0;
    s.effectiveRemainingPercent = 0;
    s.level = 'critical';
    const wk = p.accounts[0]!.pools.find((x) => x.key === 'weekly')!;
    wk.remainingPercent = null;
    wk.effectiveRemainingPercent = null;
    wk.level = 'unknown';
    const w = api.buildWidget(p, 'medium', { now });
    const meters = images(w).map((i: any) => i.image.ops.filter((o: any) => o.op === 'rect'));
    // 0% → all segments off; unknown → all off too, but the row keeps the dash text elsewhere
    expect(meters[0]!.every((o: any) => o.color.hex === '#2F343A')).toBe(true);
    expect(api.pctText(wk)).toBe('—');
    expect(api.pctText(s)).toBe('0%');
  });

  it('hides values whose window reset after a cached observation', async () => {
    const { api } = await loadScript();
    const p = payload(1);
    const later = new Date(now.getTime() + 3 * 3600_000); // session resets in 1h
    const sel = api.selectAccounts(p, api.parseParams(''), later);
    const s = sel[0].pools.find((x: any) => x.key === 'session');
    expect(s.remainingPercent).toBeNull();
    expect(s.effectiveRemainingPercent).toBeNull();
    expect(s.freshness).toBe('reset_passed');
  });

  it('a waiting account whose window has reset shows "awaiting update", not the old low value', async () => {
    const { api } = await loadScript();
    const p = payload(6);
    const waiting = p.accounts.find((a) => a.category === 'waiting' && a.nextReset?.slot === 'short')!;
    const later = new Date(new Date(waiting.nextReset!.resetsAt).getTime() + 60_000);
    const a = api.selectAccounts(p, api.parseParams(''), later).find((x: any) => x.id === waiting.id);
    expect(a.awaiting).toBe(true);
    expect(api.leadOf(a, later).text).toBe('—');
  });

  it('parses widget parameters', async () => {
    const { api } = await loadScript();
    expect(api.parseParams('provider=Anthropic;sort=reset;favorites;dial')).toEqual({ sort: 'reset', favorites: true, provider: 'anthropic', account: null, dial: true });
    expect(api.parseParams('sort=bogus').sort).toBe('board');
    const p = payload(6);
    expect(api.selectAccounts(p, api.parseParams('provider=google'), now).every((a: any) => a.provider === 'google')).toBe(true);
    expect(api.selectAccounts(p, api.parseParams('favorites'), now).map((a: any) => a.label)).toEqual(['Account C']);
  });
});

describe('dial', () => {
  it('draws one arc per 5-hour reset within 12 hours, waiting accounts thicker and red', async () => {
    const { api } = await loadScript();
    const p = payload(6);
    const sel = api.selectAccounts(p, api.parseParams(''), now);
    const model = api.dialModel(sel, now, 4);
    const expected = sel.filter((a: any) => a.category !== 'unavailable').length;
    expect(model.arcs.length + model.overflow.length).toBe(expected);
    expect(model.arcs.length).toBeLessThanOrEqual(4);
    // rings are ordered by reset time
    const times = model.arcs.map((a: any) => a.resetInSeconds);
    expect([...times].sort((x, y) => x - y)).toEqual(times);
    const w = api.buildWidget(p, 'small', { now, parameter: 'dial' });
    const ops = images(w)[0]!.image.ops;
    const arcStrokes = ops.filter((o: any) => o.op === 'stroke' && o.points.length > 3 && o.width >= 1.8);
    expect(arcStrokes.length).toBe(model.arcs.length);
    const crit = arcStrokes.filter((o: any) => o.color.hex === '#F26D66');
    expect(crit.length).toBe(model.arcs.filter((a: any) => a.critical).length);
    expect(ops.some((o: any) => o.op === 'text' && o.text === (model.next.clock))).toBe(true);
  });

  it('medium dial lists upcoming resets', async () => {
    const { api } = await loadScript();
    const t = texts(api.buildWidget(payload(6), 'medium', { now, parameter: 'dial' }));
    expect(t).toContain('文字盤は今から12時間');
    expect(t.filter((x: string) => /^\d{1,2}:\d{2}$/.test(x)).length).toBeGreaterThan(0);
  });

  it('lock screen circular shows minutes until the next recovery', async () => {
    const { api } = await loadScript();
    const p = payload(6);
    const w = api.buildWidget(p, 'accessoryCircular', { now });
    const ops = images(w)[0]!.image.ops.filter((o: any) => o.op === 'text').map((o: any) => o.text);
    const model = api.dialModel(api.selectAccounts(p, api.parseParams(''), now), now, 3);
    const mins = Math.round(model.next.resetInSeconds / 60);
    expect(ops).toEqual(mins < 100 ? [String(mins), '分'] : [String(Math.round(model.next.resetInSeconds / 3600)), '時間']);
  });
});

describe('runtime behaviour', () => {
  const kc = { 'aiusage.baseUrl': 'https://usage.example.com', 'aiusage.token': 'aiu_wid_abcdefghijklmnopqrstuvwxyz0123' };

  it('fetches with the bearer token, renders and caches', async () => {
    const { api, state, files } = await loadScript({ keychain: kc, family: 'small', parameter: 'provider=openai', respond: { status: 200, body: payload(4) } });
    await api.main();
    expect(state.requests[0].url).toBe('https://usage.example.com/api/v1/widget?pools=6&limit=30&sort=board&provider=openai');
    expect(state.requests[0].headers.Authorization).toBe('Bearer aiu_wid_abcdefghijklmnopqrstuvwxyz0123');
    expect(state.widget).toBeTruthy();
    expect(state.widget.url).toBe('https://usage.example.com');
    expect(files.has('/docs/aiusage-widget-cache.json')).toBe(true);
    expect(state.completed).toBe(true);
  });

  it('shows cached data marked offline when the network fails', async () => {
    const cache = JSON.stringify({ payload: payload(2), cachedAt: at });
    const { api, state } = await loadScript({ keychain: kc, family: 'medium', files: { '/docs/aiusage-widget-cache.json': cache }, respond: null });
    await api.main();
    const t = texts(state.widget);
    expect(t.some((x: string) => x.startsWith('オフライン・'))).toBe(true);
    expect(t.some((x: string) => x.startsWith('Account A'))).toBe(true);
  });

  it('handles a revoked token without crashing', async () => {
    const { api, state } = await loadScript({ keychain: kc, family: 'medium', respond: { status: 401, body: { error: 'invalid or revoked token' } } });
    await api.main();
    expect(texts(state.widget).join(' ')).toMatch(/トークンが拒否されました/);
  });

  it('asks to set up when not configured', async () => {
    const { api, state } = await loadScript({ family: 'small' });
    await api.main();
    expect(texts(state.widget).join(' ')).toMatch(/「AI Usage」を実行して設定/);
  });

  it('setup in the app validates the URL and token and stores them in the Keychain', async () => {
    const bad = await loadScript({ inApp: true, alertAnswers: [{ choice: 0 }, { choice: 0, fields: ['http://usage.example.com', 'aiu_wid_abcdefghijklmnopqrstuvwxyz0123'] }, { choice: 0 }] });
    await bad.api.main();
    expect(bad.keychain.size).toBe(0);
    const devToken = await loadScript({ inApp: true, alertAnswers: [{ choice: 0 }, { choice: 0, fields: ['https://usage.example.com', 'aiu_dev_abcdefghijklmnopqrstuvwxyz0123'] }, { choice: 0 }] });
    await devToken.api.main();
    expect(devToken.keychain.size).toBe(0); // device (write) tokens are refused
    const ok = await loadScript({ inApp: true, respond: { status: 200, body: payload(2) }, alertAnswers: [{ choice: 0 }, { choice: 0, fields: ['https://usage.example.com/', 'aiu_wid_abcdefghijklmnopqrstuvwxyz0123'] }] });
    await ok.api.main();
    expect(ok.keychain.get('aiusage.baseUrl')).toBe('https://usage.example.com');
    expect(ok.keychain.get('aiusage.token')).toBe('aiu_wid_abcdefghijklmnopqrstuvwxyz0123');
    expect(ok.state.widget).toBeNull(); // in-app preview presents instead of setWidget
  });
});
