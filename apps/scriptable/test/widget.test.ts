import { describe, expect, it } from 'vitest';
import { buildWidgetPayload, type AccountInput } from '@aiusage/core/view';
import { images, loadScript, measure, texts } from './mock-runtime.mjs';

const now = new Date();
const at = new Date(now.getTime() - 3 * 60_000).toISOString();
const inH = (h: number) => new Date(now.getTime() + h * 3600_000).toISOString();

function pool(key: string, label: string, usedPercent: number | null, resetH = 2, extra: Record<string, unknown> = {}) {
  return { key, label, unit: 'percent' as const, windowKind: 'rolling' as const, usedPercent, status: usedPercent === null ? ('unknown' as const) : ('ok' as const), resetsAt: inH(resetH), observedAt: at, confidence: 'official' as const, ...extra };
}

function payload(n = 6, longLabels = false) {
  const providers = ['openai', 'anthropic', 'google', 'xai'];
  const accounts: AccountInput[] = Array.from({ length: n }, (_, i) => ({
    id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
    provider: providers[i % providers.length]!,
    label: longLabels ? `A very long account name number ${i} that keeps going` : `Account ${String.fromCharCode(65 + i)}`,
    plan: i % 2 ? 'Max' : 'Plus',
    status: i === 3 ? 'auth_required' : 'ok',
    favorite: i === 2,
    pools: i === 3 ? [] : [pool('session', 'Session', (i * 17) % 100, 1 + i), pool('weekly', 'Weekly', (i * 29) % 100, 40, { windowKind: 'weekly' }), pool('weekly_fable', 'Weekly (Fable)', 10, 40, { parentKey: 'weekly' })],
  }));
  return buildWidgetPayload(accounts, [{ id: 'd', name: 'PC', lastSeenAt: at, intervalSeconds: 900 }], { now });
}

const FAMILIES = ['small', 'medium', 'large', 'accessoryRectangular', 'accessoryCircular', 'accessoryInline'] as const;

describe('layout fits every widget size', () => {
  for (const family of FAMILIES) {
    for (const [n, long] of [
      [1, false],
      [6, false],
      [30, true],
    ] as const) {
      it(`${family} with ${n} account(s)${long ? ', long labels' : ''}`, async () => {
        const { api } = await loadScript();
        const w = api.buildWidget(payload(n, long), family, { now });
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
});

describe('content', () => {
  it('small shows the most important pools (critical first, then favorites) with numbers', async () => {
    const { api } = await loadScript();
    const w = api.buildWidget(payload(6), 'small', { now });
    const t = texts(w);
    expect(t[0]).toBe('AI Usage');
    const rows = api.topPools(api.selectAccounts(payload(6), api.parseParams(''), now), 4);
    expect(rows[0].p.level).toBe('critical');
    expect(rows.some((r: any) => r.a.favorite)).toBe(true);
    expect(t.some((x: string) => x.startsWith('Account C'))).toBe(true); // favorite
    // labels in the small widget are short enough to leave room for the value
    const long = texts(api.buildWidget(payload(6, true), 'small', { now })).filter((x: string) => x.includes(' · '));
    expect(long.length).toBeGreaterThan(0);
    expect(long.every((x: string) => x.length <= 16)).toBe(true);
    expect(t.some((x: string) => /[✓!✕?] \d+%/.test(x))).toBe(true);
    expect(w.refreshAfterDate.getTime()).toBeGreaterThan(now.getTime());
  });

  it('medium/large show accounts with status and "more" hint when truncated', async () => {
    const { api } = await loadScript();
    const large = api.buildWidget(payload(30), 'large', { now });
    const t = texts(large);
    expect(t.some((x: string) => /^\+\d+ more in the dashboard$/.test(x))).toBe(true);
    const big = texts(api.buildWidget(payload(6), 'large', { now }));
    expect(big.some((x: string) => x.includes('Sign-in required'))).toBe(true);
    const medium = texts(api.buildWidget(payload(6), 'medium', { now }));
    expect(medium.filter((x: string) => /^(★ )?Account [A-Z]$/.test(x)).length).toBeGreaterThanOrEqual(4);
  });

  it('never shows child pools (e.g. Fable share) as separate top-level rows', async () => {
    const { api } = await loadScript();
    const t = texts(api.buildWidget(payload(3), 'large', { now }));
    expect(t.some((x: string) => x.includes('Fable'))).toBe(false);
  });

  it('uses the status color for bars and keeps unknown separate from zero', async () => {
    const { api } = await loadScript();
    const p = payload(1);
    p.accounts[0]!.pools[0]!.remainingPercent = 0;
    p.accounts[0]!.pools[0]!.level = 'critical';
    p.accounts[0]!.pools[1]!.remainingPercent = null;
    p.accounts[0]!.pools[1]!.level = 'unknown';
    const w = api.buildWidget(p, 'medium', { now });
    const t = texts(w);
    expect(t).toContain('✕ 0%');
    expect(t).toContain('? —');
    const fills = images(w).map((i: any) => i.image.fills);
    expect(fills[0]).toEqual(['#8a8f98']); // 0% → track only, no fill
  });

  it('hides values whose window reset after a cached observation', async () => {
    const { api } = await loadScript();
    const p = payload(1);
    const later = new Date(now.getTime() + 3 * 3600_000); // session resets in 1h
    const sel = api.selectAccounts(p, api.parseParams(''), later);
    const s = sel[0].pools.find((x: any) => x.key === 'session');
    expect(s.remainingPercent).toBeNull();
    expect(s.freshness).toBe('reset_passed');
  });

  it('parses widget parameters', async () => {
    const { api } = await loadScript();
    expect(api.parseParams('provider=Anthropic;sort=reset;favorites')).toEqual({ sort: 'reset', favorites: true, provider: 'anthropic', account: null });
    expect(api.parseParams('sort=bogus').sort).toBe('priority');
    const p = payload(6);
    expect(api.selectAccounts(p, api.parseParams('provider=google'), now).every((a: any) => a.provider === 'google')).toBe(true);
    expect(api.selectAccounts(p, api.parseParams('favorites'), now).map((a: any) => a.label)).toEqual(['Account C']);
  });
});

describe('runtime behaviour', () => {
  const kc = { 'aiusage.baseUrl': 'https://usage.example.com', 'aiusage.token': 'aiu_wid_abcdefghijklmnopqrstuvwxyz0123' };

  it('fetches with the bearer token, renders and caches', async () => {
    const { api, state, files } = await loadScript({ keychain: kc, family: 'small', parameter: 'provider=openai', respond: { status: 200, body: payload(4) } });
    await api.main();
    expect(state.requests[0].url).toBe('https://usage.example.com/api/v1/widget?pools=3&limit=30&sort=priority&provider=openai');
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
    expect(t.some((x: string) => x.startsWith('offline · '))).toBe(true);
    expect(t.some((x: string) => x.startsWith('Account A'))).toBe(true);
  });

  it('handles a revoked token without crashing', async () => {
    const { api, state } = await loadScript({ keychain: kc, family: 'medium', respond: { status: 401, body: { error: 'invalid or revoked token' } } });
    await api.main();
    expect(texts(state.widget).join(' ')).toMatch(/Token rejected/);
  });

  it('asks to set up when not configured', async () => {
    const { api, state } = await loadScript({ family: 'small' });
    await api.main();
    expect(texts(state.widget).join(' ')).toMatch(/run “AI Usage” to set up/);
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
