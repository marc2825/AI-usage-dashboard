import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
const mk = (d: string) => (mkdirSync(d, { recursive: true }), d);
import { mapRateLimits, newestRolloutFile, parseRolloutRateLimits } from '../src/adapters/codex.js';
import { collectAccount, collectAll } from '../src/collect.js';
import { loadStore } from '../src/store.js';
import { fakeProc, log, makeConfig, tempPaths } from './helpers.js';

const source = { adapter: 'codex', method: 'official_cli' as const, detail: 'app-server' };
const at = '2026-11-29T12:00:00.000Z';

describe('mapRateLimits (official app-server schema)', () => {
  it('maps primary/secondary windows, credits and plan', () => {
    const pools = mapRateLimits(
      {
        rateLimits: {
          limitId: 'codex',
          primary: { usedPercent: 18, windowDurationMins: 300, resetsAt: 1795960800 },
          secondary: { usedPercent: 58, windowDurationMins: 10080, resetsAt: 1796400000 },
          credits: { hasCredits: true, unlimited: false, balance: '112.5' },
          planType: 'plus',
        },
      },
      at,
      source,
    );
    const byKey = Object.fromEntries(pools.map((p) => [p.key, p]));
    expect(byKey['codex.primary']).toMatchObject({ label: '5h', windowKind: 'rolling', windowSeconds: 18000, usedPercent: 18, status: 'ok' });
    expect(byKey['codex.primary']!.resetsAt).toBe(new Date(1795960800 * 1000).toISOString());
    expect(byKey['codex.secondary']).toMatchObject({ label: 'Weekly', windowKind: 'weekly', usedPercent: 58 });
    expect(byKey['codex.credits']).toMatchObject({ unit: 'credits', remaining: 112.5, windowKind: 'none' });
    expect(byKey['codex.primary']!.sharedWith).toContain('codex-cli');
  });

  it('maps model-specific buckets from rateLimitsByLimitId without hard-coding names', () => {
    const pools = mapRateLimits(
      {
        rateLimits: { limitId: 'codex', primary: { usedPercent: 1, windowDurationMins: 300 } },
        rateLimitsByLimitId: {
          codex: { limitId: 'codex', primary: { usedPercent: 10, windowDurationMins: 300, resetsAt: null } },
          codex_spark: { limitId: 'codex_spark', limitName: 'GPT-5.3-Codex-Spark', primary: { usedPercent: 40, windowDurationMins: 300 }, secondary: null },
        },
      },
      at,
      source,
    );
    expect(pools.map((p) => p.key).sort()).toEqual(['codex.primary', 'codex_spark.primary']);
    expect(pools.find((p) => p.key === 'codex_spark.primary')!.label).toBe('GPT-5.3-Codex-Spark 5h');
    expect(pools.find((p) => p.key === 'codex.primary')!.resetsAt).toBeNull();
    // Model-specific limits are tagged so dashboards keep them out of the main 5-hour column.
    expect(pools.find((p) => p.key === 'codex_spark.primary')!.models).toEqual(['GPT-5.3-Codex-Spark']);
    expect(pools.find((p) => p.key === 'codex.primary')!.models).toBeUndefined();
  });

  it('keeps unknown windows out instead of inventing values', () => {
    expect(mapRateLimits({ rateLimits: { primary: null, secondary: null } }, at, source)).toEqual([]);
  });

  it('marks unlimited credits', () => {
    const p = mapRateLimits({ rateLimits: { credits: { hasCredits: true, unlimited: true, balance: null } } }, at, source);
    expect(p[0]).toMatchObject({ key: 'codex.credits', status: 'unlimited', remaining: null });
  });
});

describe('session log fallback parser', () => {
  it('extracts the latest token_count rate_limits only', () => {
    const lines = [
      JSON.stringify({ timestamp: '2026-11-29T10:00:00Z', type: 'response_item', payload: { type: 'message', content: 'secret prompt text' } }),
      JSON.stringify({ timestamp: '2026-11-29T10:01:00Z', type: 'event_msg', payload: { type: 'token_count', rate_limits: { primary: { used_percent: 10, window_minutes: 300, resets_at: 1795960800 } } } }),
      JSON.stringify({ timestamp: '2026-11-29T10:05:00Z', type: 'event_msg', payload: { type: 'token_count', rate_limits: { primary: { used_percent: 12.5, window_minutes: 300, resets_in_seconds: 3600 }, secondary: { used_percent: 40, window_minutes: 10080, resets_at: 1796400000 }, plan_type: 'plus' } } }),
    ].join('\n');
    const r = parseRolloutRateLimits(lines)!;
    expect(r.observedAt).toBe('2026-11-29T10:05:00.000Z');
    const pools = mapRateLimits(r.res, r.observedAt, { adapter: 'codex', method: 'local_log' });
    expect(pools.find((p) => p.key === 'codex.primary')).toMatchObject({ usedPercent: 12.5, confidence: 'official_unstable', resetsAt: '2026-11-29T11:05:00.000Z' });
    expect(JSON.stringify(pools)).not.toContain('secret prompt');
  });

  it('finds the newest rollout file', () => {
    const paths = tempPaths();
    const base = join(paths.stateDir, 'codexhome', 'sessions');
    mkdirSync(join(base, '2026', '11', '28'), { recursive: true });
    mkdirSync(join(base, '2026', '11', '29'), { recursive: true });
    writeFileSync(join(base, '2026', '11', '28', 'rollout-old.jsonl'), '');
    writeFileSync(join(base, '2026', '11', '29', 'rollout-new.jsonl'), '');
    expect(newestRolloutFile(base)).toMatch(/rollout-new\.jsonl$/);
  });
});

describe('codex adapter against a fake app-server process', () => {
  it('collects two accounts with separate CODEX_HOME without mixing them up', async () => {
    const paths = tempPaths();
    const config = makeConfig(paths, [
      { id: 'openai-a', adapter: 'codex', label: 'OpenAI A', options: { codexHome: mk(join(paths.stateDir, 'codex-a')) } },
      { id: 'openai-b', adapter: 'codex', label: 'OpenAI B', options: { codexHome: mk(join(paths.stateDir, 'codex-b')) } },
    ]);
    await collectAll({ paths, config, log, proc: fakeProc({ codex: 'fake-codex-app-server.mjs' }) });
    const s = loadStore(paths);
    const a = s.accounts['openai-a']!;
    const b = s.accounts['openai-b']!;
    expect(a.status).toBe('ok');
    expect(b.status).toBe('ok');
    expect(a.identity).toMatchObject({ email: 'alice@example.com', stableId: 'acct-a', plan: 'plus' });
    expect(b.identity).toMatchObject({ email: 'bob@example.com', stableId: 'acct-b', plan: 'pro' });
    expect(a.pools['codex.primary']!.usedPercent).toBe(18);
    expect(b.pools['codex.primary']!.usedPercent).toBe(85);
    expect(a.pools['codex.primary']!.source.clientVersion).toBe('0.172.0');
  });

  it('reports auth_required when Codex is not signed in', async () => {
    const paths = tempPaths();
    const config = makeConfig(paths, [{ id: 'o', adapter: 'codex', label: 'O', options: { codexHome: paths.stateDir } }]);
    const st = await collectAccount(config.accounts[0]!, { paths, config, log, proc: fakeProc({ codex: 'fake-codex-app-server.mjs' }, { FAKE_MODE: 'unauth' }) });
    expect(st.status).toBe('auth_required');
    expect(Object.keys(st.pools)).toHaveLength(0);
  });

  it('reports unsupported for API-key auth', async () => {
    const paths = tempPaths();
    const config = makeConfig(paths, [{ id: 'o', adapter: 'codex', label: 'O', options: { codexHome: paths.stateDir } }]);
    const st = await collectAccount(config.accounts[0]!, { paths, config, log, proc: fakeProc({ codex: 'fake-codex-app-server.mjs' }, { FAKE_MODE: 'apikey' }) });
    expect(st.status).toBe('unsupported');
  });

  it('times out a hanging app-server and keeps previous data', async () => {
    const paths = tempPaths();
    const config = makeConfig(paths, [{ id: 'o', adapter: 'codex', label: 'O', options: { timeoutSeconds: 5, codexHome: paths.stateDir } }]);
    await collectAccount(config.accounts[0]!, { paths, config, log, proc: fakeProc({ codex: 'fake-codex-app-server.mjs' }) });
    const st = await collectAccount(config.accounts[0]!, { paths, config, log, proc: fakeProc({ codex: 'fake-codex-app-server.mjs' }, { FAKE_MODE: 'hang' }) });
    expect(st.status).toBe('error');
    expect(st.error?.code).toBe('timeout');
    expect(st.pools['codex.primary']!.usedPercent).toBe(18); // previous value retained
    expect(st.failures).toBe(1);
  }, 20000);

  it('reports auth_required with the login command when CODEX_HOME does not exist', async () => {
    const paths = tempPaths();
    const config = makeConfig(paths, [{ id: 'o', adapter: 'codex', label: 'O', options: { codexHome: join(paths.stateDir, 'missing') } }]);
    const st = await collectAccount(config.accounts[0]!, { paths, config, log, proc: fakeProc({ codex: 'fake-codex-app-server.mjs' }) });
    expect(st.status).toBe('auth_required');
    expect(st.error?.message).toMatch(/codex login/);
  });

  it('reports not_installed when codex is missing', async () => {
    const paths = tempPaths();
    const config = makeConfig(paths, [{ id: 'o', adapter: 'codex', label: 'O', options: { codexHome: paths.stateDir } }]);
    const st = await collectAccount(config.accounts[0]!, { paths, config, log, proc: fakeProc({}) });
    expect(st.status).toBe('not_installed');
  });
});
