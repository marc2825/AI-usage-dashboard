import { and, eq, isNull, sql } from 'drizzle-orm';
import type { Deps, Principal, PrincipalKind } from './context';
import { newToken, sha256Hex } from './crypto';
import { apiTokens, devices, sessions } from './db/schema';
import { bearer, getCookie, HttpError } from './http';

export const SESSION_COOKIE = 'aiu_session';

export function isSecureRequest(req: Request): boolean {
  return new URL(req.url).protocol === 'https:' || req.headers.get('x-forwarded-proto') === 'https';
}

export function sessionCookie(token: string, expires: Date, secure: boolean): string {
  return [
    `${SESSION_COOKIE}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Expires=${expires.toUTCString()}`,
    secure ? 'Secure' : '',
  ]
    .filter(Boolean)
    .join('; ');
}

export function clearSessionCookie(secure: boolean): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Expires=Thu, 01 Jan 1970 00:00:00 GMT${secure ? '; Secure' : ''}`;
}

export async function createSession(deps: Deps, userId: string, userAgent: string | null): Promise<{ token: string; expiresAt: Date }> {
  const token = newToken('ses');
  const expiresAt = new Date(deps.now().getTime() + deps.env.SESSION_DAYS * 86400_000);
  await deps.db.insert(sessions).values({ id: sha256Hex(token), userId, expiresAt, userAgent: userAgent?.slice(0, 200) ?? null, lastUsedAt: deps.now() });
  return { token, expiresAt };
}

export async function destroySession(deps: Deps, token: string): Promise<void> {
  await deps.db.delete(sessions).where(eq(sessions.id, sha256Hex(token)));
}

/** Reject cross-site state-changing requests authenticated by cookie. */
export function assertSameOrigin(req: Request, appUrl?: string): void {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return;
  const origin = req.headers.get('origin');
  const reqOrigin = new URL(req.url).origin;
  const allowed = new Set([reqOrigin]);
  if (appUrl) allowed.add(new URL(appUrl).origin);
  const fwdHost = req.headers.get('x-forwarded-host');
  if (fwdHost) allowed.add(`${req.headers.get('x-forwarded-proto') ?? 'https'}://${fwdHost}`);
  if (origin) {
    if (!allowed.has(origin)) throw new HttpError(403, 'cross-origin request rejected');
    return;
  }
  const site = req.headers.get('sec-fetch-site');
  if (site && site !== 'same-origin' && site !== 'none') throw new HttpError(403, 'cross-site request rejected');
}

async function sessionPrincipal(deps: Deps, token: string): Promise<Principal | null> {
  const id = sha256Hex(token);
  const rows = await deps.db.select().from(sessions).where(eq(sessions.id, id)).limit(1);
  const s = rows[0];
  if (!s) return null;
  const now = deps.now();
  if (s.expiresAt.getTime() <= now.getTime()) {
    await deps.db.delete(sessions).where(eq(sessions.id, id));
    return null;
  }
  // Sliding expiry, throttled to limit writes.
  if (!s.lastUsedAt || now.getTime() - s.lastUsedAt.getTime() > 10 * 60_000) {
    const half = (deps.env.SESSION_DAYS * 86400_000) / 2;
    const patch: Partial<typeof sessions.$inferInsert> = { lastUsedAt: now };
    if (s.expiresAt.getTime() - now.getTime() < half) patch.expiresAt = new Date(now.getTime() + deps.env.SESSION_DAYS * 86400_000);
    await deps.db.update(sessions).set(patch).where(eq(sessions.id, id));
  }
  return { kind: 'session', userId: s.userId, sessionId: id };
}

async function tokenPrincipal(deps: Deps, token: string): Promise<Principal | null> {
  if (!/^aiu_(dev|wid)_[A-Za-z0-9_-]{20,}$/.test(token)) return null;
  const rows = await deps.db
    .select({ t: apiTokens, deviceRevoked: devices.revokedAt })
    .from(apiTokens)
    .leftJoin(devices, eq(devices.id, apiTokens.deviceId))
    .where(and(eq(apiTokens.tokenHash, sha256Hex(token)), isNull(apiTokens.revokedAt)))
    .limit(1);
  const r = rows[0];
  if (!r) return null;
  const now = deps.now();
  if (r.t.expiresAt && r.t.expiresAt.getTime() <= now.getTime()) return null;
  if (r.t.kind === 'device' && (!r.t.deviceId || r.deviceRevoked)) return null;
  if (!r.t.lastUsedAt || now.getTime() - r.t.lastUsedAt.getTime() > 5 * 60_000) {
    await deps.db.update(apiTokens).set({ lastUsedAt: now }).where(eq(apiTokens.id, r.t.id));
  }
  return {
    kind: r.t.kind === 'device' ? 'device' : 'widget',
    userId: r.t.userId,
    tokenId: r.t.id,
    ...(r.t.deviceId ? { deviceId: r.t.deviceId } : {}),
  };
}

/**
 * Authenticate a request. Bearer tokens (device/widget) take precedence over the
 * session cookie. `allowed` lists the principal kinds accepted by the endpoint;
 * e.g. a widget (read-only) token can never reach a write endpoint.
 */
export async function authenticate(deps: Deps, req: Request, allowed: PrincipalKind[]): Promise<Principal> {
  const b = bearer(req);
  let p: Principal | null = null;
  if (b) {
    p = await tokenPrincipal(deps, b);
    if (!p) throw new HttpError(401, 'invalid or revoked token');
  } else {
    const c = getCookie(req, 'aiu_session');
    if (c) p = await sessionPrincipal(deps, c);
    if (!p) throw new HttpError(401, 'not authenticated');
    assertSameOrigin(req, deps.env.APP_URL);
  }
  if (!allowed.includes(p.kind)) throw new HttpError(403, `this endpoint does not accept ${p.kind} credentials`);
  return p;
}

/** Session lookup by raw cookie value (for server components). */
export async function sessionFromCookieValue(deps: Deps, token: string | undefined | null): Promise<Principal | null> {
  return token ? sessionPrincipal(deps, token) : null;
}

export async function optionalSession(deps: Deps, req: Request): Promise<Principal | null> {
  const c = getCookie(req, 'aiu_session');
  return c ? sessionPrincipal(deps, c) : null;
}

/** Revoke everything that belongs to a device. */
export async function revokeDevice(deps: Deps, userId: string, deviceId: string): Promise<boolean> {
  const now = deps.now();
  const res = await deps.db
    .update(devices)
    .set({ revokedAt: now })
    .where(and(eq(devices.id, deviceId), eq(devices.userId, userId), isNull(devices.revokedAt)))
    .returning({ id: devices.id });
  await deps.db.update(apiTokens).set({ revokedAt: now }).where(and(eq(apiTokens.deviceId, deviceId), eq(apiTokens.userId, userId), isNull(apiTokens.revokedAt)));
  return res.length > 0;
}

export { sql };
