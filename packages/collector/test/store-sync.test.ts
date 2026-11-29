import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
const mk = (...p: string[]) => { const d = join(...p); mkdirSync(d, { recursive: true }); return d; };
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { SyncRequest } from '@aiusage/core';
import { makePool } from '../src/adapters/types.js';
import { collectAll, nextRunDelaySeconds } from '../src/collect.js';
import { saveSecrets } from '../src/config.js';
import { fingerprint, resolveIdentity } from '../src/identity.js';
import { startLocalServer } from '../src/server.js';
import { loadStore, mergePools, newAccountState, readOutbox } from '../src/store.js';
import { buildSyncRequest, linkDevice, syncNow } from '../src/sync.js';
import { parseResetText } from '../src/timeparse.js';
import { fakeProc, log, makeConfig, tempPaths } from './helpers.js';

const src = { adapter: 'test', method: 'official_cli' as const };
const pool = (key: string, usedPercent: number | null, observedAt: string, resetsAt: string | null = null) =>
  makePool({ key, label: key, usedPercent, observedAt, resetsAt, source: src, confidence: 'official', windowKind: 'rolling' });

describe('mergePools', () => {
  const now = new Date('2026-11-29T12:00:00Z');
  it('never replaces a newer observation with an older one', () => {
    const st = newAccountState('a', 'openai', 'codex', 'A');
    mergePools(st, [pool('p', 50, '2026-11-29T11:50:00Z')], now, 900);
    const q = mergePools(st, [pool('p', 10, '2026-11-29T11:40:00Z')], now, 900);
    expect(q).toHaveLength(0);
    expect(st.pools.p!.usedPercent).toBe(50);
  });

  it('queues changes immediately and unchanged values only at the heartbeat interval', () => {
    const st = newAccountState('a', 'openai', 'codex', 'A');
    expect(mergePools(st, [pool('p', 50, '2026-11-29T11:00:00Z')], now, 900)).toHaveLength(1);
    expect(mergePools(st, [pool('p', 50, '2026-11-29T11:05:00Z')], now, 900)).toHaveLength(0); // unchanged, < heartbeat
    expect(mergePools(st, [pool('p', 55, '2026-11-29T11:06:00Z')], now, 900)).toHaveLength(1); // changed
    expect(mergePools(st, [pool('p', 55, '2026-11-29T11:30:00Z')], now, 900)).toHaveLength(1); // heartbeat
    expect(st.pools.p!.observedAt).toBe('2026-11-29T11:30:00Z'); // freshness still updated locally
  });

  it('carries a known future reset time over when a source omits it within the same window', () => {
    const st = newAccountState('a', 'anthropic', 'claude', 'A');
    mergePools(st, [pool('weekly_all', 20, '2026-11-29T11:00:00Z', '2026-12-01T00:00:00.000Z')], now, 900);
    mergePools(st, [pool('weekly_all', 25, '2026-11-29T11:30:00Z', null)], now, 900);
    expect(st.pools.weekly_all!.resetsAt).toBe('2026-12-01T00:00:00.000Z');
    // usage decreased -> the window probably reset -> do not carry over
    mergePools(st, [pool('weekly_all', 1, '2026-11-29T11:45:00Z', null)], now, 900);
    expect(st.pools.weekly_all!.resetsAt).toBeNull();
  });
});

describe('fingerprints', () => {
  it('same provider identity + same user salt => same fingerprint on every device', () => {
    const salt = 'ab'.repeat(32);
    expect(fingerprint(salt, 'openai', 'Acct-A')).toBe(fingerprint(salt, 'openai', 'acct-a'));
    expect(fingerprint(salt, 'openai', 'acct-a')).not.toBe(fingerprint(salt, 'anthropic', 'acct-a'));
    expect(fingerprint(salt, 'openai', 'acct-a')).not.toBe(fingerprint('cd'.repeat(32), 'openai', 'acct-a'));
    expect(fingerprint(salt, 'openai', 'acct-a')).toMatch(/^[a-f0-9]{32}$/);
  });

  it('falls back to a device-local identity when the provider identity is unknown', () => {
    const paths = tempPaths();
    const config = makeConfig(paths, [{ id: 'x', adapter: 'grok', label: 'X' }]);
    const st = newAccountState('x', 'xai', 'grok-build', 'X');
    expect(resolveIdentity(config, config.accounts[0]!, st).identityKind).toBe('local');
    const config2 = makeConfig(paths, [{ id: 'x', adapter: 'grok', label: 'X', identity: 'me@example.com' }]);
    expect(resolveIdentity(config2, config2.accounts[0]!, st).identityKind).toBe('provider');
  });

  it('shares only a masked email by default', () => {
    const paths = tempPaths();
    const config = makeConfig(paths, [{ id: 'a', adapter: 'codex', label: 'A' }]);
    const st = newAccountState('a', 'openai', 'codex', 'A');
    st.identity = { stableId: 'acct', email: 'alice@example.com' };
    const r = resolveIdentity(config, config.accounts[0]!, st);
    expect(r.email).toBeNull();
    expect(r.emailMasked).toBe('a***e@e*****e.com');
  });
});

async function seed() {
  const paths = tempPaths();
  const config = makeConfig(
    paths,
    [
      { id: 'openai-a', adapter: 'codex', label: 'OpenAI A', options: { codexHome: mk(paths.stateDir, 'codex-a') } },
      { id: 'openai-b', adapter: 'codex', label: 'OpenAI B', options: { codexHome: mk(paths.stateDir, 'codex-b') } },
    ],
    { cloud: { url: 'https://usage.example.com', deviceId: '11111111-1111-4111-8111-111111111111', accountSalt: 'ef'.repeat(32), linkedAt: '2026-11-29T00:00:00Z' } },
  );
  saveSecrets(paths, { deviceToken: 'aiu_dev_testtokenvalue1234567890' });
  await collectAll({ paths, config, log, proc: fakeProc({ codex: 'fake-codex-app-server.mjs' }) });
  return { paths, config };
}

describe('sync payload', () => {
  it('is schema-valid and contains no credentials, paths or raw emails', async () => {
    const { paths, config } = await seed();
    const { body } = buildSyncRequest(config, loadStore(paths), readOutbox(paths), new Date());
    const parsed = SyncRequest.parse(body);
    expect(parsed.accounts).toHaveLength(2);
    const fps = new Set(parsed.accounts.map((a) => a.fingerprint));
    expect(fps.size).toBe(2); // two different accounts stay distinct
    const json = JSON.stringify(parsed);
    expect(json).not.toMatch(/alice@example\.com|bob@example\.com/);
    expect(json).not.toMatch(/aiu_dev_|acct-a|acct-b|codex-b|token|password|cookie/i);
    expect(json).not.toContain(paths.stateDir);
    expect(parsed.accounts.every((a) => a.identityKind === 'provider')).toBe(true);
  });

  it('acknowledges the outbox on success and is idempotent per batch', async () => {
    const { paths, config } = await seed();
    const seen: any[] = [];
    const fakeFetch = (async (url: URL, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      seen.push({ url: String(url), auth: new Headers(init.headers).get('authorization'), body });
      return new Response(JSON.stringify({ ok: true, batchId: body.batchId, serverTime: new Date().toISOString(), duplicate: false, accepted: 1, ignoredOlder: 0, accounts: body.accounts.length, clockSkewSeconds: 0 }), { status: 200 });
    }) as unknown as typeof fetch;
    expect(readOutbox(paths).length).toBeGreaterThan(0);
    const r = await syncNow({ paths, config, log, fetch: fakeFetch });
    expect(r.ok).toBe(true);
    expect(readOutbox(paths)).toHaveLength(0);
    expect(seen[0].url).toBe('https://usage.example.com/api/v1/sync');
    expect(seen[0].auth).toBe('Bearer aiu_dev_testtokenvalue1234567890');
  });

  it('keeps the outbox and backs off when the network is down (no crash)', async () => {
    const { paths, config } = await seed();
    const n = readOutbox(paths).length;
    const failing = (async () => {
      throw new TypeError('fetch failed: ECONNREFUSED');
    }) as unknown as typeof fetch;
    const r = await syncNow({ paths, config, log, fetch: failing });
    expect(r.ok).toBe(false);
    expect(readOutbox(paths)).toHaveLength(n);
    const s = loadStore(paths).sync!;
    expect(s.failures).toBe(1);
    expect(new Date(s.nextAttemptAt!).getTime()).toBeGreaterThan(Date.now());
    const skipped = await syncNow({ paths, config, log, fetch: failing });
    expect(skipped.skipped).toBe('backing off');
  });

  it('stops and reports when the device token is revoked', async () => {
    const { paths, config } = await seed();
    const r = await syncNow({ paths, config, log, fetch: (async () => new Response('{}', { status: 401 })) as unknown as typeof fetch });
    expect(r.revoked).toBe(true);
    expect(readOutbox(paths).length).toBeGreaterThan(0);
  });

  it('refuses to link over plain http to a remote host', async () => {
    const { paths, config } = await seed();
    await expect(linkDevice({ paths, config }, 'http://usage.example.com', 'ABCDEF12')).rejects.toThrow(/https/);
  });

  it('links via pairing code, stores the token in the secrets file and re-queues data', async () => {
    const paths = tempPaths();
    const config = makeConfig(paths, []);
    const fakeFetch = (async () =>
      new Response(JSON.stringify({ deviceId: '22222222-2222-4222-8222-222222222222', deviceToken: 'aiu_dev_new', accountSalt: '12'.repeat(32), serverTime: new Date().toISOString() }), { status: 200 })) as unknown as typeof fetch;
    const c = await linkDevice({ paths, config, fetch: fakeFetch }, 'https://usage.example.com/devices', 'ABCD-1234', 'Laptop');
    expect(c.cloud?.url).toBe('https://usage.example.com');
    expect(readFileSync(paths.configFile, 'utf8')).not.toContain('aiu_dev_new');
    expect(readFileSync(paths.secretsFile, 'utf8')).toContain('aiu_dev_new');
  });
});

describe('scheduling backoff', () => {
  const acc = { id: 'a', adapter: 'codex', label: 'A', enabled: true, shareEmail: 'masked', options: {} } as any;
  it('uses the interval when healthy and backs off exponentially on errors', () => {
    const r = () => 0.5;
    expect(nextRunDelaySeconds(acc, { status: 'ok', failures: 0 }, r)).toBe(600);
    expect(nextRunDelaySeconds(acc, { status: 'error', failures: 1 }, r)).toBe(1200);
    expect(nextRunDelaySeconds(acc, { status: 'error', failures: 10 }, r)).toBe(6 * 3600);
    expect(nextRunDelaySeconds(acc, { status: 'auth_required', failures: 0 }, r)).toBe(1800);
  });
});

describe('local widget API', () => {
  async function call(port: number, path: string, headers: Record<string, string>, method = 'GET'): Promise<{ status: number; body: any }> {
    return new Promise((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
        let d = '';
        res.on('data', (c) => (d += c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: d ? JSON.parse(d) : null }));
      });
      req.on('error', reject);
      req.end();
    });
  }

  it('requires the token, rejects foreign hosts/origins and serves the widget payload', async () => {
    const { paths, config } = await seed();
    let refreshed = 0;
    const server = await startLocalServer({ paths, getConfig: () => config, token: 'aiu_loc_secret', host: '127.0.0.1', port: 0, log, onRefresh: () => refreshed++ });
    const port = (server.address() as AddressInfo).port;
    try {
      const host = `127.0.0.1:${port}`;
      expect((await call(port, '/api/v1/widget', { host })).status).toBe(401);
      expect((await call(port, '/api/v1/widget', { host, authorization: 'Bearer wrong' })).status).toBe(401);
      expect((await call(port, '/api/v1/widget', { host: `evil.example:${port}`, authorization: 'Bearer aiu_loc_secret' })).status).toBe(421);
      expect((await call(port, '/api/v1/widget', { host, origin: 'https://evil.example', authorization: 'Bearer aiu_loc_secret' })).status).toBe(403);
      const ok = await call(port, '/api/v1/widget', { host, authorization: 'Bearer aiu_loc_secret' });
      expect(ok.status).toBe(200);
      expect(ok.body.accounts.map((a: any) => a.label)).toEqual(['OpenAI A', 'OpenAI B']);
      expect(JSON.stringify(ok.body)).not.toContain('alice@example.com');
      expect((await call(port, '/api/v1/refresh', { host, authorization: 'Bearer aiu_loc_secret' }, 'POST')).status).toBe(202);
      expect(refreshed).toBe(1);
    } finally {
      server.close();
    }
  });
});

describe('reset text parsing', () => {
  const now = new Date('2026-11-29T12:00:00Z');
  it('clock-only texts resolve to the next occurrence in the given zone', () => {
    expect(parseResetText('5am (Europe/Vienna)', now)).toBe('2026-11-30T04:00:00.000Z');
    expect(parseResetText('3pm (Asia/Tokyo)', now)).toBe('2026-11-30T06:00:00.000Z');
    expect(parseResetText('11:30pm (UTC)', now)).toBe('2026-11-29T23:30:00.000Z');
  });
  it('date + time texts, across DST and year boundaries', () => {
    expect(parseResetText('Dec 2 at 12am (Europe/Vienna)', now)).toBe('2026-12-01T23:00:00.000Z');
    expect(parseResetText('Jan 3, 9:00am (America/New_York)', now)).toBe('2027-01-03T14:00:00.000Z');
    expect(parseResetText('Jul 3 at 9am (America/New_York)', new Date('2026-06-01T00:00:00Z'))).toBe('2026-07-03T13:00:00.000Z');
  });
  it('returns null for date-only or unparseable texts', () => {
    expect(parseResetText('Nov 27', now)).toBeNull();
    expect(parseResetText('soon', now)).toBeNull();
  });
});
