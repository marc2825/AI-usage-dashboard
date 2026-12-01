/**
 * Framework-agnostic API: (Request) => Response. Mounted by the Next.js catch-all
 * route at /api/v1/[...path]; integration tests call it directly.
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { PairRequest, SyncRequest, VERSION_FALLBACK } from './version';
import type { Deps, Principal } from './context';
import { authenticate, clearSessionCookie, createSession, destroySession, isSecureRequest, optionalSession, revokeDevice, sessionCookie } from './auth';
import { getCookie, clientIp, errorResponse, HttpError, json, readJson } from './http';
import { checkRate } from './ratelimit';
import { ingestSync } from './services/ingest';
import {
  AccountPatch,
  changePassword,
  checkLogin,
  cleanup,
  createPairingCode,
  createRule,
  createUser,
  createWidgetToken,
  Credentials,
  deleteAccount,
  deleteRule,
  listRules,
  listTokens,
  pairDevice,
  patchAccount,
  patchSettings,
  putSubscription,
  renameDevice,
  reorderAccounts,
  revokeToken,
  RuleBody,
  SettingsPatch,
  SubscriptionBody,
  userCount,
} from './services/manage';
import { getUserSettings, listDevices, loadAccounts, poolHistory, toDeviceInputs, widgetPayload } from './services/views';
import { timingSafeEqual } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { users } from './db/schema';

type Handler = (req: Request, deps: Deps, params: Record<string, string>) => Promise<Response>;
interface Route {
  method: string;
  pattern: RegExp;
  keys: string[];
  handler: Handler;
}

const routes: Route[] = [];
function route(method: string, path: string, handler: Handler) {
  const keys: string[] = [];
  const pattern = new RegExp(`^${path.replace(/:([a-zA-Z]+)/g, (_, k) => (keys.push(k), '([^/]+)'))}$`);
  routes.push({ method, pattern, keys, handler });
}

function parse<T>(schema: z.ZodType<T>, data: unknown): T {
  const r = schema.safeParse(data);
  if (!r.success) throw new HttpError(400, `invalid request: ${r.error.issues.slice(0, 3).map((i) => `${i.path.join('.') || '(root)'} ${i.message}`).join('; ')}`);
  return r.data;
}

const Uuid = z.uuid();
function uuidParam(v: string | undefined): string {
  return parse(Uuid, v);
}

const ip = (req: Request, deps: Deps) => clientIp(req, deps.env.TRUST_PROXY === 'true');

function setupAllowed(deps: Deps, token: string | undefined): void {
  if (deps.env.SETUP_TOKEN) {
    const a = Buffer.from(token ?? '');
    const b = Buffer.from(deps.env.SETUP_TOKEN);
    if (a.length !== b.length || !timingSafeEqual(a, b)) throw new HttpError(403, 'invalid setup token');
    return;
  }
  if (deps.env.NODE_ENV === 'production' && deps.env.ALLOW_OPEN_SETUP !== 'true') {
    throw new HttpError(403, 'set SETUP_TOKEN (or ALLOW_OPEN_SETUP=true) to create the first account');
  }
}

async function loginResponse(req: Request, deps: Deps, userId: string, status = 200): Promise<Response> {
  const s = await createSession(deps, userId, req.headers.get('user-agent'));
  return json({ ok: true }, status, { 'set-cookie': sessionCookie(s.token, s.expiresAt, isSecureRequest(req)) });
}

// ---------------- public ----------------

route('GET', '/health', async () => json({ ok: true, version: VERSION_FALLBACK }));

route('GET', '/auth/state', async (req, deps) => {
  const n = await userCount(deps);
  const s = await optionalSession(deps, req);
  return json({
    hasUsers: n > 0,
    setupRequiresToken: !!deps.env.SETUP_TOKEN || deps.env.NODE_ENV === 'production',
    signupAllowed: deps.env.ALLOW_SIGNUP === 'true',
    authenticated: !!s,
  });
});

route('POST', '/auth/setup', async (req, deps) => {
  await checkRate(deps, `setup:${ip(req, deps)}`, 10, 3600);
  const body = parse(Credentials.extend({ setupToken: z.string().max(200).optional() }).strict(), await readJson(req));
  setupAllowed(deps, body.setupToken);
  if ((await userCount(deps)) > 0) throw new HttpError(409, 'setup already completed');
  const u = await createUser(deps, body.email, body.password);
  return loginResponse(req, deps, u.id, 201);
});

route('POST', '/auth/signup', async (req, deps) => {
  if (deps.env.ALLOW_SIGNUP !== 'true') throw new HttpError(403, 'sign-up is disabled');
  await checkRate(deps, `signup:${ip(req, deps)}`, 5, 3600);
  const body = parse(Credentials, await readJson(req));
  const u = await createUser(deps, body.email, body.password);
  return loginResponse(req, deps, u.id, 201);
});

route('POST', '/auth/login', async (req, deps) => {
  const body = parse(Credentials.extend({ password: z.string().min(1).max(200) }).strict(), await readJson(req));
  await checkRate(deps, `login:ip:${ip(req, deps)}`, 30, 900);
  await checkRate(deps, `login:email:${createHash('sha256').update(body.email).digest('hex').slice(0, 24)}`, 10, 900);
  const userId = await checkLogin(deps, body.email, body.password);
  if (!userId) throw new HttpError(401, 'invalid email or password');
  return loginResponse(req, deps, userId);
});

route('POST', '/auth/logout', async (req, deps) => {
  const c = getCookie(req, 'aiu_session');
  if (c) await destroySession(deps, c);
  return json({ ok: true }, 200, { 'set-cookie': clearSessionCookie(isSecureRequest(req)) });
});

route('POST', '/devices/pair', async (req, deps) => {
  await checkRate(deps, `pair:${ip(req, deps)}`, 10, 600);
  const body = parse(PairRequest, await readJson(req));
  const r = await pairDevice(deps, body.code, body.deviceName, body.platform);
  return json({ ...r, serverTime: deps.now().toISOString() }, 201);
});

route('GET', '/cron/cleanup', async (req, deps) => cron(req, deps));
route('POST', '/cron/cleanup', async (req, deps) => cron(req, deps));
async function cron(req: Request, deps: Deps): Promise<Response> {
  const secret = deps.env.CRON_SECRET;
  const got = req.headers.get('authorization') ?? '';
  const a = Buffer.from(got);
  const b = Buffer.from(`Bearer ${secret ?? ''}`);
  if (!secret || a.length !== b.length || !timingSafeEqual(a, b)) throw new HttpError(401, 'unauthorized');
  return json({ ok: true, deleted: await cleanup(deps) });
}

// ---------------- session ----------------

const session = (req: Request, deps: Deps) => authenticate(deps, req, ['session']);

route('GET', '/me', async (req, deps) => {
  const p = await session(req, deps);
  const u = (await deps.db.select({ email: users.email, createdAt: users.createdAt }).from(users).where(eq(users.id, p.userId)).limit(1))[0];
  return json({ email: u?.email ?? null, createdAt: u?.createdAt ?? null, settings: await getUserSettings(deps, p.userId) });
});

route('POST', '/auth/password', async (req, deps) => {
  const p = await session(req, deps);
  const body = parse(z.object({ current: z.string().min(1).max(200), next: z.string().min(10).max(200) }).strict(), await readJson(req));
  await changePassword(deps, p.userId, body.current, body.next, p.sessionId);
  return json({ ok: true });
});

route('POST', '/devices/pairing-codes', async (req, deps) => {
  const p = await session(req, deps);
  await checkRate(deps, `paircode:${p.userId}`, 20, 3600);
  const body = parse(z.object({ deviceName: z.string().trim().max(120).optional() }).strict(), await readJson(req));
  return json(await createPairingCode(deps, p.userId, body.deviceName), 201);
});

route('GET', '/devices', async (req, deps) => {
  const p = await session(req, deps);
  const rows = await listDevices(deps, p.userId, new URL(req.url).searchParams.get('all') === '1');
  return json({ devices: rows.map((d) => ({ ...d, state: toDeviceInputs([d])[0] })) });
});

route('PATCH', '/devices/:id', async (req, deps, params) => {
  const p = await session(req, deps);
  const body = parse(z.object({ name: z.string().trim().min(1).max(120) }).strict(), await readJson(req));
  await renameDevice(deps, p.userId, uuidParam(params.id), body.name);
  return json({ ok: true });
});

route('DELETE', '/devices/:id', async (req, deps, params) => {
  const p = await session(req, deps);
  if (!(await revokeDevice(deps, p.userId, uuidParam(params.id)))) throw new HttpError(404, 'device not found');
  return json({ ok: true });
});

route('GET', '/accounts/:id', async (req, deps, params) => {
  const p = await session(req, deps);
  const [a] = await loadAccounts(deps, p.userId, { accountId: uuidParam(params.id) });
  if (!a) throw new HttpError(404, 'account not found');
  return json({ account: a });
});

route('PATCH', '/accounts/:id', async (req, deps, params) => {
  const p = await session(req, deps);
  await patchAccount(deps, p.userId, uuidParam(params.id), parse(AccountPatch, await readJson(req)));
  return json({ ok: true });
});

route('DELETE', '/accounts/:id', async (req, deps, params) => {
  const p = await session(req, deps);
  await deleteAccount(deps, p.userId, uuidParam(params.id));
  return json({ ok: true });
});

route('PUT', '/accounts/:id/subscription', async (req, deps, params) => {
  const p = await session(req, deps);
  await putSubscription(deps, p.userId, uuidParam(params.id), parse(SubscriptionBody, await readJson(req)));
  return json({ ok: true });
});

route('POST', '/accounts/reorder', async (req, deps) => {
  const p = await session(req, deps);
  const body = parse(z.object({ ids: z.array(z.uuid()).max(500) }).strict(), await readJson(req));
  await reorderAccounts(deps, p.userId, body.ids);
  return json({ ok: true });
});

route('GET', '/settings', async (req, deps) => {
  const p = await session(req, deps);
  return json({ settings: await getUserSettings(deps, p.userId) });
});

route('PATCH', '/settings', async (req, deps) => {
  const p = await session(req, deps);
  await patchSettings(deps, p.userId, parse(SettingsPatch, await readJson(req)));
  return json({ ok: true, settings: await getUserSettings(deps, p.userId) });
});

route('GET', '/tokens', async (req, deps) => {
  const p = await session(req, deps);
  return json({ tokens: await listTokens(deps, p.userId) });
});

route('POST', '/tokens', async (req, deps) => {
  const p = await session(req, deps);
  await checkRate(deps, `tokens:${p.userId}`, 30, 3600);
  const body = parse(z.object({ name: z.string().trim().min(1).max(120), expiresInDays: z.number().int().min(1).max(3650).optional() }).strict(), await readJson(req));
  return json(await createWidgetToken(deps, p.userId, body.name, body.expiresInDays), 201);
});

route('DELETE', '/tokens/:id', async (req, deps, params) => {
  const p = await session(req, deps);
  await revokeToken(deps, p.userId, uuidParam(params.id));
  return json({ ok: true });
});

route('GET', '/notification-rules', async (req, deps) => {
  const p = await authenticate(deps, req, ['session', 'widget']);
  return json({ rules: await listRules(deps, p.userId) });
});

route('POST', '/notification-rules', async (req, deps) => {
  const p = await session(req, deps);
  return json({ rule: await createRule(deps, p.userId, parse(RuleBody, await readJson(req))) }, 201);
});

route('DELETE', '/notification-rules/:id', async (req, deps, params) => {
  const p = await session(req, deps);
  await deleteRule(deps, p.userId, uuidParam(params.id));
  return json({ ok: true });
});

// ---------------- device (write) ----------------

route('POST', '/sync', async (req, deps) => {
  const p = await authenticate(deps, req, ['device']);
  await checkRate(deps, `sync:${p.deviceId}`, 120, 600);
  const body = parse(SyncRequest, await readJson(req));
  return json(await ingestSync(deps, p, body));
});

// ---------------- read (session or read-only widget token) ----------------

async function reader(req: Request, deps: Deps): Promise<Principal> {
  const p = await authenticate(deps, req, ['session', 'widget']);
  if (p.kind === 'widget') await checkRate(deps, `read:${p.tokenId}`, 120, 60);
  return p;
}

route('GET', '/usage/latest', async (req, deps) => {
  const p = await reader(req, deps);
  const [accs, devs, settings] = await Promise.all([loadAccounts(deps, p.userId), listDevices(deps, p.userId), getUserSettings(deps, p.userId)]);
  return json({ generatedAt: deps.now().toISOString(), settings, accounts: accs, devices: toDeviceInputs(devs) });
});

route('GET', '/usage/history', async (req, deps) => {
  const p = await reader(req, deps);
  const q = new URL(req.url).searchParams;
  const accountId = uuidParam(q.get('accountId') ?? undefined);
  const poolKey = parse(z.string().min(1).max(120), q.get('poolKey'));
  const days = parse(z.coerce.number().int().min(1).max(366).default(7), q.get('days') ?? undefined);
  const to = deps.now();
  const from = new Date(to.getTime() - days * 86400_000);
  return json(await poolHistory(deps, p.userId, accountId, poolKey, from, to));
});

const WidgetQuery = z.object({
  sort: z.enum(['board', 'priority', 'remaining', 'reset']).default('priority'),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  pools: z.coerce.number().int().min(1).max(64).optional(),
  provider: z.string().max(40).optional(),
  favorites: z.enum(['1', 'true']).optional(),
  account: z.string().optional(),
});

route('GET', '/widget', async (req, deps) => {
  const p = await reader(req, deps);
  const q = parse(WidgetQuery, Object.fromEntries(new URL(req.url).searchParams));
  const payload = await widgetPayload(deps, p.userId, {
    sort: q.sort,
    limit: q.limit,
    poolsPerAccount: q.pools,
    provider: q.provider,
    favoritesOnly: !!q.favorites,
    accountIds: q.account ? q.account.split(',').filter((x) => Uuid.safeParse(x).success) : undefined,
  });
  // ETag over the data (excluding the generation time) lets clients poll cheaply.
  const { generatedAt: _g, ...stable } = payload;
  const etag = `"${createHash('sha256').update(JSON.stringify(stable)).digest('base64url').slice(0, 27)}"`;
  const headers = { etag, 'cache-control': 'private, no-cache' };
  if (req.headers.get('if-none-match') === etag) return new Response(null, { status: 304, headers });
  return json(payload, 200, headers);
});

// ---------------- dispatcher ----------------

export function createApi(getDeps: () => Promise<Deps> | Deps) {
  return {
    async handle(req: Request): Promise<Response> {
      try {
        const url = new URL(req.url);
        const path = url.pathname.replace(/^\/api\/v1/, '') || '/';
        let methodMismatch = false;
        for (const r of routes) {
          const m = r.pattern.exec(path);
          if (!m) continue;
          if (r.method !== req.method) {
            methodMismatch = true;
            continue;
          }
          const params: Record<string, string> = {};
          r.keys.forEach((k, i) => (params[k] = decodeURIComponent(m[i + 1]!)));
          return await r.handler(req, await getDeps(), params);
        }
        return json({ error: methodMismatch ? 'method not allowed' : 'not found' }, methodMismatch ? 405 : 404);
      } catch (err) {
        return errorResponse(err);
      }
    },
  };
}
