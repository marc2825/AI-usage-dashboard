import { describe, expect, it } from 'vitest';
import { mapStatuslineQuota, mapUsageReport, windowFromName } from '../src/adapters/antigravity.js';
import { mapCodexbarEntry } from '../src/adapters/codexbar.js';
import { mapGrokBilling } from '../src/adapters/grok.js';
import { mapOpenRouter, openrouterAdapter } from '../src/adapters/openrouter.js';
import { updateAntigravityDrop } from '../src/bridge.js';
import { collectAccount } from '../src/collect.js';
import { fakeProc, log, makeConfig, tempPaths } from './helpers.js';

const now = new Date('2026-11-29T12:00:00Z');

describe('antigravity', () => {
  it('maps the status-line quota map (bucket names are not hard-coded)', () => {
    const paths = tempPaths();
    const drop = updateAntigravityDrop(
      paths,
      'default',
      {
        cwd: '/secret',
        email: 'g@example.com',
        plan_tier: 'AI Pro',
        version: '1.2.11',
        quota: {
          'gemini-weekly': { remaining_fraction: 0.92, reset_time: '2026-12-03T10:00:00Z' },
          'gemini-4-neon-5h': { remaining_fraction: 0.33, reset_in_seconds: 3600 },
          weird: { remaining_fraction: null },
        },
      },
      now,
    );
    expect(JSON.stringify(drop)).not.toContain('/secret');
    const pools = mapStatuslineQuota(drop);
    const k = Object.fromEntries(pools.map((p) => [p.key, p]));
    expect(k['antigravity.gemini_weekly']).toMatchObject({ windowKind: 'weekly', resetsAt: '2026-12-03T10:00:00.000Z' });
    expect(k['antigravity.gemini_weekly']!.usedPercent).toBeCloseTo(8);
    expect(k['antigravity.gemini_4_neon_5h']).toMatchObject({ windowKind: 'rolling', resetsAt: '2026-11-29T13:00:00.000Z' });
    expect(k['antigravity.weird']).toMatchObject({ usedPercent: null, status: 'unknown' });
  });

  it('maps the `agy -p /usage --output-format json` report', () => {
    const pools = mapUsageReport(
      {
        status: 'SUCCESS',
        command: {
          name: 'usage',
          data: {
            groups: [
              { name: 'Gemini Models', buckets: [{ id: 'gemini-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: 0.99 }] },
              {
                name: 'Gemini 4 Argon',
                description: 'For paid Pro plans, Argon quota is separate.',
                buckets: [{ id: 'gemini-argon-wtu-weekly', name: 'Gemini 4 Argon Weekly Limit', window: 'weekly', remaining_fraction: 0.53, reset_time: '2026-10-23T10:24:14Z' }, { id: 'off', name: 'Off', disabled: true }],
              },
            ],
          },
        },
      },
      now,
    )!;
    expect(pools.map((p) => p.key)).toEqual(['antigravity.gemini_weekly', 'antigravity.gemini_argon_wtu_weekly', 'antigravity.off']);
    expect(pools[1]!.label).toBe('Gemini 4 Argon Weekly Limit');
    expect(pools[0]!.label).toBe('Gemini Models: Weekly Limit Remaining');
    expect(pools[2]!.status).toBe('unavailable');
    expect(mapUsageReport({ status: 'ERROR', command: { name: 'usage' } }, now)).toBeNull();
  });

  it('window inference', () => {
    expect(windowFromName('five_hour').kind).toBe('rolling');
    expect(windowFromName('Daily').kind).toBe('daily');
    expect(windowFromName('x').kind).toBe('unknown');
  });
});

describe('grok', () => {
  it('maps the ACP billing payload', () => {
    const { pools, plan } = mapGrokBilling(
      {
        subscription_tier: 'SuperGrok',
        config: {
          creditUsagePercent: 37.5,
          currentPeriod: { start: '2026-11-24T00:00:00Z', end: '2026-12-01T00:00:00Z' },
          productUsage: [{ product: 'Grok Build', usagePercent: 20 }],
          prepaidBalance: { val: 1250 },
        },
      },
      now.toISOString(),
    );
    expect(plan).toBe('SuperGrok');
    const k = Object.fromEntries(pools.map((p) => [p.key, p]));
    expect(k['grok.usage']).toMatchObject({ usedPercent: 37.5, windowKind: 'weekly', label: 'Weekly usage', resetsAt: '2026-12-01T00:00:00.000Z' });
    expect(k['grok.product.grok_build']).toMatchObject({ usedPercent: 20, parentKey: 'grok.usage' });
    expect(k['grok.prepaid']).toMatchObject({ unit: 'usd', remaining: 12.5 });
  });

  it('derives percent from on-demand cap/used and treats empty prepaid as zero', () => {
    const { pools } = mapGrokBilling({ config: { onDemandCap: { val: 200 }, onDemandUsed: { val: 50 }, billingPeriodEnd: '2026-12-15T00:00:00Z', prepaidBalance: {} } }, now.toISOString());
    expect(pools.find((p) => p.key === 'grok.usage')!.usedPercent).toBe(25);
    expect(pools.find((p) => p.key === 'grok.prepaid')!.remaining).toBe(0);
  });

  it('collects through a fake ACP agent and handles missing billing method', async () => {
    const paths = tempPaths();
    const config = makeConfig(paths, [{ id: 'x', adapter: 'grok', label: 'xAI A', identity: 'me@example.com' }]);
    const ok = await collectAccount(config.accounts[0]!, { paths, config, log, proc: fakeProc({ grok: 'fake-grok-agent.mjs' }) });
    expect(ok.status).toBe('ok');
    expect(ok.identity.plan).toBe('SuperGrok');
    expect(ok.pools['grok.usage']!.usedPercent).toBe(37.5);
    const paths2 = tempPaths();
    const config2 = makeConfig(paths2, [{ id: 'x', adapter: 'grok', label: 'xAI A' }]);
    const no = await collectAccount(config2.accounts[0]!, { paths: paths2, config: config2, log, proc: fakeProc({ grok: 'fake-grok-agent.mjs' }, { FAKE_MODE: 'nobilling' }) });
    expect(no.status).toBe('unsupported');
  });
});

describe('codexbar import', () => {
  it('maps CodexBar JSON to canonical keys for codex and generic keys otherwise', () => {
    const entry = {
      provider: 'codex',
      version: '0.6.0',
      source: 'openai-web',
      usage: {
        primary: { usedPercent: 28, windowMinutes: 300, resetsAt: '2025-12-04T19:15:00Z' },
        secondary: { usedPercent: 59, windowMinutes: 10080, resetsAt: '2025-12-05T17:00:00Z' },
        tertiary: null,
        updatedAt: '2025-12-04T18:10:22Z',
        identity: { providerID: 'codex', accountEmail: 'user@example.com', loginMethod: 'plus' },
      },
      credits: { remaining: 112.4, updatedAt: '2025-12-04T18:10:21Z' },
    };
    const m = mapCodexbarEntry(entry, 'codex', now)!;
    expect(m.pools.map((p) => p.key)).toEqual(['codex.primary', 'codex.secondary', 'codex.credits']);
    expect(m.pools[0]).toMatchObject({ confidence: 'imported', observedAt: '2025-12-04T18:10:22.000Z' });
    expect(m.pools[0]!.source.detail).toBe('codexbar:openai-web');
    expect(m.email).toBe('user@example.com');
    const g = mapCodexbarEntry({ provider: 'gemini', usage: { primary: { usedPercent: 10, windowMinutes: 1440 } } }, 'gemini', now)!;
    expect(g.pools[0]!.key).toBe('codexbar.gemini.primary');
  });
});

describe('openrouter', () => {
  it('maps key limits and credits', () => {
    const pools = mapOpenRouter(
      { data: { label: 'k', limit: 50, limit_remaining: 12.5, limit_reset: 'monthly', usage: 37.5 } },
      { data: { total_credits: 100, total_usage: 40 } },
      now.toISOString(),
    );
    expect(pools[0]).toMatchObject({ key: 'openrouter.key_limit', unit: 'usd', limit: 50, remaining: 12.5, windowKind: 'monthly' });
    expect(pools[1]).toMatchObject({ key: 'openrouter.credits', limit: 100, used: 40, remaining: 60 });
    expect(mapOpenRouter({ data: { limit: null } }, null, now.toISOString())[0]!.status).toBe('unlimited');
  });

  it('reads the key from an env var and never sends it anywhere except the provider', async () => {
    const paths = tempPaths();
    const config = makeConfig(paths, [{ id: 'or', adapter: 'openrouter', label: 'OR' }]);
    const calls: Array<{ url: string; auth: string | null }> = [];
    const fakeFetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, auth: new Headers(init.headers).get('authorization') });
      if (url.endsWith('/key')) return new Response(JSON.stringify({ data: { label: 'k', limit: null } }), { status: 200 });
      return new Response('{}', { status: 403 });
    }) as unknown as typeof fetch;
    const st = await collectAccount(config.accounts[0]!, { paths, config, log, fetch: fakeFetch, env: { OPENROUTER_API_KEY: 'sk-or-test-1234567890abcdef' } });
    expect(st.status).toBe('ok');
    expect(calls.every((c) => c.url.startsWith('https://openrouter.ai/'))).toBe(true);
    const missing = await openrouterAdapter.collect({
      account: config.accounts[0]!,
      paths,
      now: () => now,
      log,
      env: {},
      proc: fakeProc({}),
      fetch: fakeFetch,
      state: {},
      force: false,
    });
    expect(missing.status).toBe('auth_required');
  });
});

describe('manual adapter', () => {
  it('emits manual values with their entry time', async () => {
    const paths = tempPaths();
    const config = makeConfig(paths, [
      {
        id: 'g1',
        adapter: 'manual',
        label: 'Google One',
        provider: 'google',
        service: 'google-one',
        options: { pools: [{ key: 'google-one.ai_credits', label: 'AI credits', unit: 'credits', windowKind: 'monthly', limit: 1000, remaining: 640, updatedAt: '2026-11-28T09:00:00Z' }] },
      },
    ]);
    const st = await collectAccount(config.accounts[0]!, { paths, config, log });
    expect(st.provider).toBe('google');
    expect(st.pools['google-one.ai_credits']).toMatchObject({ remaining: 640, limit: 1000, confidence: 'manual', observedAt: '2026-11-28T09:00:00Z' });
  });
});
