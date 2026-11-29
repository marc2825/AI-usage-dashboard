import { randomUUID } from 'node:crypto';
import type { SyncRequestInput } from '@aiusage/core';
import { createApi } from '../src/server/api';
import type { Deps } from '../src/server/context';
import { createDb } from '../src/server/db/client';
import { loadEnv } from '../src/server/env';

export const ORIGIN = 'http://localhost:3000';

export async function createTestApp(envOverrides: Record<string, string> = {}) {
  const handle = await createDb('pglite:memory');
  let nowMs = new Date('2026-11-29T12:00:00Z').getTime();
  const deps: Deps = {
    db: handle.db,
    env: loadEnv({ NODE_ENV: 'test', CRON_SECRET: 'cron-secret-0123456789', ...envOverrides }),
    now: () => new Date(nowMs),
  };
  const api = createApi(() => deps);
  const clock = {
    get: () => new Date(nowMs),
    set: (iso: string) => (nowMs = new Date(iso).getTime()),
    advance: (seconds: number) => (nowMs += seconds * 1000),
  };
  return { api, deps, clock, close: () => handle.close() };
}

export type App = Awaited<ReturnType<typeof createTestApp>>;

export interface CallOpts {
  method?: string;
  body?: unknown;
  cookie?: string;
  token?: string;
  origin?: string | null;
  headers?: Record<string, string>;
  ip?: string;
}

export async function call(app: App, path: string, o: CallOpts = {}): Promise<{ status: number; body: any; headers: Headers }> {
  const headers: Record<string, string> = { ...(o.headers ?? {}) };
  if (o.body !== undefined) headers['content-type'] = 'application/json';
  if (o.cookie) headers.cookie = o.cookie;
  if (o.token) headers.authorization = `Bearer ${o.token}`;
  if (o.origin !== null && (o.method ?? 'GET') !== 'GET') headers.origin = o.origin ?? ORIGIN;
  headers['x-forwarded-for'] = o.ip ?? '203.0.113.7';
  const res = await app.api.handle(
    new Request(`${ORIGIN}/api/v1${path}`, { method: o.method ?? 'GET', headers, body: o.body === undefined ? undefined : JSON.stringify(o.body) }),
  );
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null, headers: res.headers };
}

export async function setupUser(app: App, email = 'owner@example.com', password = 'correct horse battery'): Promise<string> {
  const r = await call(app, '/auth/setup', { method: 'POST', body: { email, password } });
  if (r.status !== 201) throw new Error(`setup failed: ${r.status} ${JSON.stringify(r.body)}`);
  return cookieFrom(r.headers);
}

export async function signupUser(app: App, email: string, password = 'another strong pw'): Promise<string> {
  const r = await call(app, '/auth/signup', { method: 'POST', body: { email, password } });
  if (r.status !== 201) throw new Error(`signup failed: ${r.status} ${JSON.stringify(r.body)}`);
  return cookieFrom(r.headers);
}

export function cookieFrom(h: Headers): string {
  const sc = h.get('set-cookie') ?? '';
  return sc.split(';')[0]!;
}

export async function pairDevice(app: App, cookie: string, name = 'Desktop-PC'): Promise<{ deviceId: string; token: string; salt: string }> {
  const c = await call(app, '/devices/pairing-codes', { method: 'POST', cookie, body: { deviceName: name } });
  const p = await call(app, '/devices/pair', { method: 'POST', origin: null, body: { code: c.body.code, deviceName: name, platform: 'win32' } });
  if (p.status !== 201) throw new Error(`pair failed: ${p.status} ${JSON.stringify(p.body)}`);
  return { deviceId: p.body.deviceId, token: p.body.deviceToken, salt: p.body.accountSalt };
}

export function pool(key: string, usedPercent: number | null, observedAt: string, extra: Record<string, unknown> = {}) {
  return {
    snapshotId: randomUUID(),
    key,
    label: key === 'codex.primary' ? '5h' : key,
    unit: 'percent',
    windowKind: 'rolling',
    windowSeconds: 18000,
    usedPercent,
    status: usedPercent === null ? 'unknown' : 'ok',
    resetsAt: '2026-11-29T15:00:00Z',
    observedAt,
    source: { adapter: 'codex', method: 'official_cli', detail: 'app-server' },
    confidence: 'official',
    ...extra,
  };
}

export function syncBody(accounts: Array<Record<string, unknown>>, extra: Partial<SyncRequestInput> = {}): SyncRequestInput {
  return {
    batchId: randomUUID(),
    sentAt: '2026-11-29T12:00:00Z',
    collector: { version: '0.1.0', platform: 'win32' },
    intervalSeconds: 900,
    accounts: accounts as SyncRequestInput['accounts'],
    ...extra,
  };
}

export function account(fingerprint: string, pools: unknown[], extra: Record<string, unknown> = {}) {
  return {
    fingerprint,
    identityKind: 'provider',
    provider: 'openai',
    service: 'codex',
    label: 'OpenAI A',
    plan: 'plus',
    emailMasked: 'a***e@e*****e.com',
    status: 'ok',
    checkedAt: '2026-11-29T11:59:00Z',
    pools,
    ...extra,
  };
}

export const FP_A = 'a'.repeat(32);
export const FP_B = 'b'.repeat(32);
