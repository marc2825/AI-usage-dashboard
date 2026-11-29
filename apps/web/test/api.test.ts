import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildMigrationsModule } from '../scripts/embed-migrations.mjs';
import { account, call, createTestApp, FP_A, FP_B, pairDevice, pool, setupUser, signupUser, syncBody, type App } from './helpers';

let app: App;
beforeEach(async () => {
  app = await createTestApp({ ALLOW_SIGNUP: 'true' });
});
afterEach(async () => {
  await app.close();
});

describe('migrations', () => {
  it('embedded migrations are in sync with drizzle/*.sql', () => {
    expect(readFileSync(new URL('../src/server/db/migrations.generated.ts', import.meta.url), 'utf8')).toBe(buildMigrationsModule());
  });
});

describe('auth', () => {
  it('setup creates the owner once, then login/logout work', async () => {
    const cookie = await setupUser(app);
    expect(cookie).toMatch(/^aiu_session=aiu_ses_/);
    expect((await call(app, '/auth/setup', { method: 'POST', body: { email: 'x@example.com', password: 'abcdefghijkl' } })).status).toBe(409);
    expect((await call(app, '/me', { cookie })).body.email).toBe('owner@example.com');
    const bad = await call(app, '/auth/login', { method: 'POST', body: { email: 'owner@example.com', password: 'wrong password!' } });
    expect(bad.status).toBe(401);
    const ok = await call(app, '/auth/login', { method: 'POST', body: { email: 'OWNER@example.com', password: 'correct horse battery' } });
    expect(ok.status).toBe(200);
    const sc = ok.headers.get('set-cookie')!;
    expect(sc).toMatch(/HttpOnly/);
    expect(sc).toMatch(/SameSite=Lax/);
    const c2 = sc.split(';')[0]!;
    expect((await call(app, '/auth/logout', { method: 'POST', cookie: c2 })).status).toBe(200);
    expect((await call(app, '/me', { cookie: c2 })).status).toBe(401);
  });

  it('rate-limits repeated failed logins', async () => {
    await setupUser(app);
    let last = 0;
    for (let i = 0; i < 12; i++) last = (await call(app, '/auth/login', { method: 'POST', body: { email: 'owner@example.com', password: `wrong-${i}-xxxxx` } })).status;
    expect(last).toBe(429);
  });

  it('requires a setup token in production', async () => {
    const prod = await createTestApp({ NODE_ENV: 'production' });
    try {
      expect((await call(prod, '/auth/setup', { method: 'POST', body: { email: 'a@example.com', password: 'abcdefghijkl' } })).status).toBe(403);
      const withTok = await createTestApp({ NODE_ENV: 'production', SETUP_TOKEN: 'setup-token-0123456789' });
      expect((await call(withTok, '/auth/setup', { method: 'POST', body: { email: 'a@example.com', password: 'abcdefghijkl', setupToken: 'nope' } })).status).toBe(403);
      expect((await call(withTok, '/auth/setup', { method: 'POST', body: { email: 'a@example.com', password: 'abcdefghijkl', setupToken: 'setup-token-0123456789' } })).status).toBe(201);
      await withTok.close();
    } finally {
      await prod.close();
    }
  });

  it('rejects cross-site state-changing requests made with the session cookie', async () => {
    const cookie = await setupUser(app);
    const r = await call(app, '/tokens', { method: 'POST', cookie, origin: 'https://evil.example', body: { name: 'x' } });
    expect(r.status).toBe(403);
  });

  it('rejects weak passwords and unknown fields', async () => {
    expect((await call(app, '/auth/setup', { method: 'POST', body: { email: 'a@example.com', password: 'short' } })).status).toBe(400);
    expect((await call(app, '/auth/setup', { method: 'POST', body: { email: 'a@example.com', password: 'abcdefghijkl', admin: true } })).status).toBe(400);
  });
});

describe('device pairing', () => {
  it('pairing codes are single-use and expire', async () => {
    const cookie = await setupUser(app);
    const c = await call(app, '/devices/pairing-codes', { method: 'POST', cookie, body: {} });
    expect(c.body.code).toMatch(/^[0-9A-Z]{4}-[0-9A-Z]{4}$/);
    const first = await call(app, '/devices/pair', { method: 'POST', body: { code: c.body.code.toLowerCase(), deviceName: 'PC', platform: 'win32' } });
    expect(first.status).toBe(201);
    expect(first.body.deviceToken).toMatch(/^aiu_dev_/);
    expect(first.body.accountSalt).toMatch(/^[a-f0-9]{64}$/);
    expect((await call(app, '/devices/pair', { method: 'POST', body: { code: c.body.code, deviceName: 'PC2', platform: 'win32' } })).status).toBe(400);
    const c2 = await call(app, '/devices/pairing-codes', { method: 'POST', cookie, body: {} });
    app.clock.advance(11 * 60);
    expect((await call(app, '/devices/pair', { method: 'POST', body: { code: c2.body.code, deviceName: 'PC3', platform: 'win32' } })).status).toBe(400);
  });

  it('a revoked device can no longer sync', async () => {
    const cookie = await setupUser(app);
    const d = await pairDevice(app, cookie);
    expect((await call(app, '/sync', { method: 'POST', token: d.token, body: syncBody([]) })).status).toBe(200);
    expect((await call(app, `/devices/${d.deviceId}`, { method: 'DELETE', cookie })).status).toBe(200);
    expect((await call(app, '/sync', { method: 'POST', token: d.token, body: syncBody([]) })).status).toBe(401);
  });
});

describe('sync', () => {
  it('accepts snapshots, is idempotent per batch and validates input strictly', async () => {
    const cookie = await setupUser(app);
    const d = await pairDevice(app, cookie);
    const body = syncBody([account(FP_A, [pool('codex.primary', 18, '2026-11-29T11:59:00Z')])]);
    const r1 = await call(app, '/sync', { method: 'POST', token: d.token, body });
    expect(r1.status).toBe(200);
    expect(r1.body).toMatchObject({ ok: true, duplicate: false, accepted: 1, accounts: 1 });
    const r2 = await call(app, '/sync', { method: 'POST', token: d.token, body });
    expect(r2.body).toMatchObject({ duplicate: true, accepted: 0 });
    const bad = syncBody([{ ...account(FP_A, []), refreshToken: 'x' }]);
    expect((await call(app, '/sync', { method: 'POST', token: d.token, body: bad })).status).toBe(400);
    expect((await call(app, '/sync', { method: 'POST', token: d.token, body: { hello: 1 } })).status).toBe(400);
    expect((await call(app, '/sync', { method: 'POST', body })).status).toBe(401);
    expect((await call(app, '/sync', { method: 'POST', token: 'aiu_dev_forgedforgedforgedforged', body })).status).toBe(401);
  });

  it('only device tokens can write: sessions and read-only widget tokens are rejected', async () => {
    const cookie = await setupUser(app);
    const w = await call(app, '/tokens', { method: 'POST', cookie, body: { name: 'iPhone' } });
    expect(w.body.token).toMatch(/^aiu_wid_/);
    const body = syncBody([]);
    expect((await call(app, '/sync', { method: 'POST', token: w.body.token, body })).status).toBe(403);
    expect((await call(app, '/sync', { method: 'POST', cookie, body })).status).toBe(403);
    // widget token can't manage anything either
    expect((await call(app, '/tokens', { method: 'POST', token: w.body.token, body: { name: 'x' } })).status).toBe(403);
    expect((await call(app, '/settings', { method: 'PATCH', token: w.body.token, body: { staleAfterMinutes: 5 } })).status).toBe(403);
    // ...but it can read the widget
    expect((await call(app, '/widget', { token: w.body.token })).status).toBe(200);
  });

  it('merges the same account from two devices and never lets older data overwrite newer data', async () => {
    const cookie = await setupUser(app);
    const pc1 = await pairDevice(app, cookie, 'PC-1');
    const pc2 = await pairDevice(app, cookie, 'PC-2');
    await call(app, '/sync', { method: 'POST', token: pc1.token, body: syncBody([account(FP_A, [pool('codex.primary', 40, '2026-11-29T11:58:00Z')])]) });
    // PC-2 replays an older snapshot of the same account (e.g. after being offline)
    const r = await call(app, '/sync', { method: 'POST', token: pc2.token, body: syncBody([account(FP_A, [pool('codex.primary', 10, '2026-11-29T11:30:00Z')])]) });
    expect(r.body.ignoredOlder).toBe(1);
    const latest = await call(app, '/usage/latest', { cookie });
    expect(latest.body.accounts).toHaveLength(1); // one account, not two
    const a = latest.body.accounts[0];
    expect(a.pools).toHaveLength(1); // the shared pool is not duplicated
    expect(a.pools[0].usedPercent).toBe(40);
    expect(a.deviceNames.sort()).toEqual(['PC-1', 'PC-2']);
    // history keeps both observations, ordered
    const h = await call(app, `/usage/history?accountId=${a.id}&poolKey=codex.primary&days=1`, { cookie });
    expect(h.body.points.map((p: any) => p.usedPercent)).toEqual([10, 40]);
    // a newer snapshot from PC-2 wins
    await call(app, '/sync', { method: 'POST', token: pc2.token, body: syncBody([account(FP_A, [pool('codex.primary', 55, '2026-11-29T11:59:30Z')])]) });
    const l2 = await call(app, '/usage/latest', { cookie });
    expect(l2.body.accounts[0].pools[0].usedPercent).toBe(55);
  });

  it('keeps several accounts of the same provider separate', async () => {
    const cookie = await setupUser(app);
    const d = await pairDevice(app, cookie);
    await call(app, '/sync', {
      method: 'POST',
      token: d.token,
      body: syncBody([account(FP_A, [pool('codex.primary', 82, '2026-11-29T11:59:00Z')], { label: 'OpenAI A' }), account(FP_B, [pool('codex.primary', 15, '2026-11-29T11:59:00Z')], { label: 'OpenAI B' })]),
    });
    const w = await call(app, '/widget', { cookie });
    const byLabel = Object.fromEntries(w.body.accounts.map((a: any) => [a.label, a.pools[0].remainingPercent]));
    expect(byLabel).toEqual({ 'OpenAI A': 18, 'OpenAI B': 85 });
  });

  it('preserves unknown vs zero end-to-end', async () => {
    const cookie = await setupUser(app);
    const d = await pairDevice(app, cookie);
    await call(app, '/sync', {
      method: 'POST',
      token: d.token,
      body: syncBody([account(FP_A, [pool('exhausted', 100, '2026-11-29T11:59:00Z'), pool('unknown', null, '2026-11-29T11:59:00Z')])]),
    });
    const w = await call(app, '/widget', { cookie });
    const p = Object.fromEntries(w.body.accounts[0].pools.map((x: any) => [x.key, x]));
    expect(p.exhausted.remainingPercent).toBe(0);
    expect(p.exhausted.levelText).toBe('Exhausted');
    expect(p.unknown.remainingPercent).toBeNull();
    expect(p.unknown.level).toBe('unknown');
  });

  it('corrects device clock skew and clamps future observations', async () => {
    const cookie = await setupUser(app);
    const d = await pairDevice(app, cookie);
    // Device clock is 1h ahead: sentAt 13:00 while the server says 12:00.
    const r = await call(app, '/sync', {
      method: 'POST',
      token: d.token,
      body: syncBody([account(FP_A, [pool('p', 5, '2026-11-29T12:59:00Z')])], { sentAt: '2026-11-29T13:00:00Z' }),
    });
    expect(r.body.clockSkewSeconds).toBe(-3600);
    const l = await call(app, '/usage/latest', { cookie });
    expect(l.body.accounts[0].pools[0].observedAt).toBe('2026-11-29T11:59:00.000Z');
    // An observation in the future (without skew) is clamped to server time.
    await call(app, '/sync', { method: 'POST', token: d.token, body: syncBody([account(FP_B, [pool('p', 5, '2026-11-29T12:00:59Z')])]) });
    const l2 = await call(app, '/usage/latest', { cookie });
    const b = l2.body.accounts.find((a: any) => a.pools[0].observedAt.startsWith('2026-11-29T12:00:00'));
    expect(b).toBeTruthy();
  });

  it('shows auth errors per device and prefers a healthy device', async () => {
    const cookie = await setupUser(app);
    const pc1 = await pairDevice(app, cookie, 'PC-1');
    const pc2 = await pairDevice(app, cookie, 'PC-2');
    await call(app, '/sync', { method: 'POST', token: pc1.token, body: syncBody([account(FP_A, [pool('p', 5, '2026-11-29T11:58:00Z')])]) });
    await call(app, '/sync', {
      method: 'POST',
      token: pc2.token,
      body: syncBody([account(FP_A, [], { status: 'auth_required', error: { code: 'auth_required', message: 'not signed in, token aiu_dev_SHOULDNOTBESTORED123 bearer abcdefghijklmnop' }, checkedAt: '2026-11-29T11:59:00Z' })]),
    });
    const l = await call(app, '/usage/latest', { cookie });
    const a = l.body.accounts[0];
    expect(a.status).toBe('ok');
    const dev2 = a.devices.find((x: any) => x.deviceName === 'PC-2');
    expect(dev2.status).toBe('auth_required');
    expect(dev2.errorMessage).not.toContain('SHOULDNOTBESTORED');
    expect(dev2.errorMessage).not.toContain('abcdefghijklmnop');
    // only the signed-out device reports → account shows sign-in required
    await call(app, '/sync', { method: 'POST', token: pc1.token, body: syncBody([account(FP_A, [], { status: 'auth_required', checkedAt: '2026-11-29T15:00:00Z' })]) });
    const l2 = await call(app, '/usage/latest', { cookie });
    expect(l2.body.accounts[0].status).toBe('auth_required');
  });

  it('marks devices stopped on graceful shutdown and records resume gaps', async () => {
    const cookie = await setupUser(app);
    const d = await pairDevice(app, cookie);
    await call(app, '/sync', { method: 'POST', token: d.token, body: syncBody([], { lifecycle: 'resumed', resumedAfterSeconds: 7200 }) });
    let devs = (await call(app, '/devices', { cookie })).body.devices;
    expect(devs[0].lastResumeGapSeconds).toBe(7200);
    await call(app, '/sync', { method: 'POST', token: d.token, body: syncBody([], { lifecycle: 'stopping' }) });
    const w = await call(app, '/widget', { cookie });
    expect(w.body.devices[0].state).toBe('stopped');
    devs = (await call(app, '/devices', { cookie })).body.devices;
    expect(devs[0].lifecycle).toBe('stopping');
  });
});

describe('isolation between users', () => {
  it('a user can never see or modify another user’s data', async () => {
    const ownerCookie = await setupUser(app);
    const ownerDev = await pairDevice(app, ownerCookie);
    await call(app, '/sync', { method: 'POST', token: ownerDev.token, body: syncBody([account(FP_A, [pool('codex.primary', 30, '2026-11-29T11:59:00Z')])]) });
    const ownerAcc = (await call(app, '/usage/latest', { cookie: ownerCookie })).body.accounts[0];

    const evilCookie = await signupUser(app, 'mallory@example.com');
    const evilDev = await pairDevice(app, evilCookie);
    // Same fingerprint from another user creates a *separate* account for that user.
    await call(app, '/sync', { method: 'POST', token: evilDev.token, body: syncBody([account(FP_A, [pool('codex.primary', 99, '2026-11-29T11:59:30Z')])]) });
    const evilLatest = (await call(app, '/usage/latest', { cookie: evilCookie })).body.accounts;
    expect(evilLatest).toHaveLength(1);
    expect(evilLatest[0].id).not.toBe(ownerAcc.id);
    // Owner data unaffected
    expect((await call(app, '/usage/latest', { cookie: ownerCookie })).body.accounts[0].pools[0].usedPercent).toBe(30);
    // Direct access to the owner's resources is denied (404, no existence leak)
    expect((await call(app, `/accounts/${ownerAcc.id}`, { cookie: evilCookie })).status).toBe(404);
    expect((await call(app, `/accounts/${ownerAcc.id}`, { method: 'PATCH', cookie: evilCookie, body: { hidden: true } })).status).toBe(404);
    expect((await call(app, `/accounts/${ownerAcc.id}`, { method: 'DELETE', cookie: evilCookie })).status).toBe(404);
    expect((await call(app, `/devices/${ownerDev.deviceId}`, { method: 'DELETE', cookie: evilCookie })).status).toBe(404);
    expect((await call(app, `/usage/history?accountId=${ownerAcc.id}&poolKey=codex.primary`, { cookie: evilCookie })).status).toBe(404);
    const evilWidget = await call(app, '/tokens', { method: 'POST', cookie: evilCookie, body: { name: 'w' } });
    const w = await call(app, '/widget', { token: evilWidget.body.token });
    expect(w.body.accounts.map((a: any) => a.id)).toEqual([evilLatest[0].id]);
    // Different users get different fingerprint salts
    expect(ownerDev.salt).not.toBe(evilDev.salt);
  });
});

describe('widget API', () => {
  it('supports ETag polling and query filters', async () => {
    const cookie = await setupUser(app);
    const d = await pairDevice(app, cookie);
    await call(app, '/sync', {
      method: 'POST',
      token: d.token,
      body: syncBody([account(FP_A, [pool('codex.primary', 30, '2026-11-29T11:59:00Z')]), account(FP_B, [pool('session', 70, '2026-11-29T11:59:00Z')], { provider: 'anthropic', service: 'claude', label: 'Anthropic A' })]),
    });
    const w1 = await call(app, '/widget', { cookie });
    const etag = w1.headers.get('etag')!;
    expect(etag).toBeTruthy();
    const w2 = await call(app, '/widget', { cookie, headers: { 'if-none-match': etag } });
    expect(w2.status).toBe(304);
    const onlyAnthropic = await call(app, '/widget?provider=anthropic', { cookie });
    expect(onlyAnthropic.body.accounts.map((a: any) => a.label)).toEqual(['Anthropic A']);
    const sorted = await call(app, '/widget?sort=remaining&limit=1', { cookie });
    expect(sorted.body.accounts.map((a: any) => a.label)).toEqual(['Anthropic A']); // 30% remaining is lowest
    expect((await call(app, '/widget?sort=bogus', { cookie })).status).toBe(400);
  });

  it('flags stale data and hides values after a reset instead of showing old numbers', async () => {
    const cookie = await setupUser(app);
    const d = await pairDevice(app, cookie);
    await call(app, '/sync', {
      method: 'POST',
      token: d.token,
      body: syncBody([account(FP_A, [pool('session', 90, '2026-11-29T11:59:00Z', { resetsAt: '2026-11-29T13:00:00Z' }), pool('weekly', 40, '2026-11-29T11:59:00Z', { windowKind: 'weekly', resetsAt: '2026-12-02T00:00:00Z' })])]),
    });
    app.clock.advance(2 * 3600); // 14:00, PC went to sleep
    const w = await call(app, '/widget', { cookie });
    const p = Object.fromEntries(w.body.accounts[0].pools.map((x: any) => [x.key, x]));
    expect(p.session.freshness).toBe('reset_passed');
    expect(p.session.remainingPercent).toBeNull();
    expect(p.weekly.freshness).toBe('stale');
    expect(p.weekly.remainingPercent).toBe(60);
    expect(w.body.devices[0].state).toBe('late'); // last seen 2h ago (> 2×interval), still < 6h
    app.clock.advance(6 * 3600);
    expect((await call(app, '/widget', { cookie })).body.devices[0].state).toBe('offline');
  });
});

describe('account management', () => {
  it('rename, favorite, hide, reorder, subscription and settings', async () => {
    const cookie = await setupUser(app);
    const d = await pairDevice(app, cookie);
    await call(app, '/sync', { method: 'POST', token: d.token, body: syncBody([account(FP_A, [pool('p', 1, '2026-11-29T11:59:00Z')]), account(FP_B, [pool('p', 1, '2026-11-29T11:59:00Z')], { label: 'OpenAI B' })]) });
    const accs = (await call(app, '/usage/latest', { cookie })).body.accounts;
    const [a, b] = accs;
    expect((await call(app, `/accounts/${a.id}`, { method: 'PATCH', cookie, body: { displayName: 'Personal', favorite: true } })).status).toBe(200);
    expect((await call(app, `/accounts/${b.id}`, { method: 'PATCH', cookie, body: { hidden: true } })).status).toBe(200);
    expect((await call(app, `/accounts/${a.id}/subscription`, { method: 'PUT', cookie, body: { planName: 'Plus', priceAmount: 20, currency: 'usd', billingCycle: 'monthly', renewsAt: '2026-12-15' } })).status).toBe(200);
    const w = await call(app, '/widget', { cookie });
    expect(w.body.accounts.map((x: any) => x.label)).toEqual(['Personal']);
    const det = (await call(app, `/accounts/${a.id}`, { cookie })).body.account;
    expect(det.subscription).toMatchObject({ planName: 'Plus', priceAmount: '20.00', currency: 'USD', billingCycle: 'monthly', renewsAt: '2026-12-15' });
    // a collector re-sync does not overwrite the user's display name
    await call(app, '/sync', { method: 'POST', token: d.token, body: syncBody([account(FP_A, [pool('p', 2, '2026-11-29T11:59:30Z')], { label: 'Collector label' })]) });
    expect((await call(app, `/accounts/${a.id}`, { cookie })).body.account.label).toBe('Personal');
    const s = await call(app, '/settings', { method: 'PATCH', cookie, body: { thresholds: { good: 60, warn: 25 }, staleAfterMinutes: 45 } });
    expect(s.body.settings.thresholds).toEqual({ good: 60, warn: 25 });
    expect((await call(app, '/settings', { method: 'PATCH', cookie, body: { thresholds: { good: 20, warn: 30 } } })).status).toBe(400);
    expect((await call(app, '/widget', { cookie })).body.thresholds).toEqual({ good: 60, warn: 25 });
  });

  it('widget tokens can be revoked', async () => {
    const cookie = await setupUser(app);
    const t = await call(app, '/tokens', { method: 'POST', cookie, body: { name: 'iPhone' } });
    expect((await call(app, '/widget', { token: t.body.token })).status).toBe(200);
    const list = await call(app, '/tokens', { cookie });
    expect(JSON.stringify(list.body)).not.toContain(t.body.token);
    expect((await call(app, `/tokens/${t.body.id}`, { method: 'DELETE', cookie })).status).toBe(200);
    expect((await call(app, '/widget', { token: t.body.token })).status).toBe(401);
  });
});

describe('retention cron', () => {
  it('requires the cron secret and deletes old history', async () => {
    const cookie = await setupUser(app);
    const d = await pairDevice(app, cookie);
    await call(app, '/sync', { method: 'POST', token: d.token, body: syncBody([account(FP_A, [pool('p', 1, '2026-11-29T11:59:00Z')])]) });
    const reader = (await call(app, '/tokens', { method: 'POST', cookie, body: { name: 'r' } })).body.token;
    expect((await call(app, '/cron/cleanup')).status).toBe(401);
    expect((await call(app, '/cron/cleanup', { headers: { authorization: 'Bearer wrong-secret-0123456789' } })).status).toBe(401);
    app.clock.advance(91 * 86400);
    const r = await call(app, '/cron/cleanup', { headers: { authorization: 'Bearer cron-secret-0123456789' } });
    expect(r.status).toBe(200);
    expect(r.body.deleted.usageSnapshots).toBe(1);
    // latest values are kept (only history is pruned)
    expect((await call(app, '/usage/latest', { cookie })).status).toBe(401); // session expired meanwhile
    expect((await call(app, '/usage/latest', { token: reader })).body.accounts[0].pools).toHaveLength(1);
  });
});

describe('misc', () => {
  it('unknown routes and methods', async () => {
    expect((await call(app, '/nope')).status).toBe(404);
    expect((await call(app, '/health', { method: 'DELETE' })).status).toBe(405);
    expect((await call(app, '/health')).body.ok).toBe(true);
  });

  it('rejects oversized bodies and wrong content types', async () => {
    const cookie = await setupUser(app);
    const d = await pairDevice(app, cookie);
    const big = await app.api.handle(new Request('http://localhost:3000/api/v1/sync', { method: 'POST', headers: { authorization: `Bearer ${d.token}`, 'content-type': 'application/json' }, body: 'x'.repeat(600 * 1024) }));
    expect(big.status).toBe(413);
    const ct = await app.api.handle(new Request('http://localhost:3000/api/v1/sync', { method: 'POST', headers: { authorization: `Bearer ${d.token}`, 'content-type': 'text/plain' }, body: '{}' }));
    expect(ct.status).toBe(415);
  });
});
