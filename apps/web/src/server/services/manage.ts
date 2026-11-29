import { and, count, desc, eq, gt, isNull, lt, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Deps } from '../context';
import { hashPassword, newPairingCode, newSalt, newToken, normalizePairingCode, sha256Hex, tokenPrefix, verifyPassword, DUMMY_PASSWORD_HASH } from '../crypto';
import { accounts, apiTokens, devices, notificationRules, pairingCodes, rateLimits, sessions, subscriptions, syncEvents, usageSnapshots, users, quotaPools } from '../db/schema';
import { HttpError } from '../http';

export const Credentials = z
  .object({
    email: z.email().max(254).transform((s) => s.trim().toLowerCase()),
    password: z.string().min(10, 'password must be at least 10 characters').max(200),
  })
  .strict();

export async function userCount(deps: Deps): Promise<number> {
  const r = await deps.db.select({ n: count() }).from(users);
  return Number(r[0]?.n ?? 0);
}

export async function createUser(deps: Deps, email: string, password: string): Promise<{ id: string }> {
  const exists = await deps.db.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1);
  if (exists.length) throw new HttpError(409, 'an account with this email already exists');
  const [u] = await deps.db.insert(users).values({ email, passwordHash: await hashPassword(password), accountSalt: newSalt() }).returning({ id: users.id });
  return u!;
}

export async function checkLogin(deps: Deps, email: string, password: string): Promise<string | null> {
  const u = (await deps.db.select().from(users).where(eq(users.email, email)).limit(1))[0];
  // Always run scrypt so response timing does not reveal whether the email exists.
  const ok = await verifyPassword(password, u?.passwordHash ?? DUMMY_PASSWORD_HASH);
  if (!u || !ok) return null;
  await deps.db.update(users).set({ lastLoginAt: deps.now() }).where(eq(users.id, u.id));
  return u.id;
}

export async function changePassword(deps: Deps, userId: string, current: string, next: string, keepSessionId?: string): Promise<void> {
  const u = (await deps.db.select().from(users).where(eq(users.id, userId)).limit(1))[0];
  if (!u || !(await verifyPassword(current, u.passwordHash))) throw new HttpError(400, 'current password is incorrect');
  await deps.db.update(users).set({ passwordHash: await hashPassword(next) }).where(eq(users.id, userId));
  // Sign out other sessions.
  await deps.db.delete(sessions).where(keepSessionId ? and(eq(sessions.userId, userId), sql`${sessions.id} <> ${keepSessionId}`) : eq(sessions.userId, userId));
}

// ---------- devices & pairing ----------

export async function createPairingCode(deps: Deps, userId: string, deviceNameHint?: string): Promise<{ code: string; expiresAt: string }> {
  const code = newPairingCode();
  const expiresAt = new Date(deps.now().getTime() + 10 * 60_000);
  await deps.db.insert(pairingCodes).values({ codeHash: sha256Hex(normalizePairingCode(code)), userId, deviceNameHint: deviceNameHint ?? null, expiresAt });
  return { code, expiresAt: expiresAt.toISOString() };
}

export async function pairDevice(deps: Deps, code: string, deviceName: string, platform: string): Promise<{ deviceId: string; deviceToken: string; accountSalt: string }> {
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    // Consume the code atomically (single use, not expired).
    const consumed = await tx
      .update(pairingCodes)
      .set({ usedAt: now })
      .where(and(eq(pairingCodes.codeHash, sha256Hex(normalizePairingCode(code))), isNull(pairingCodes.usedAt), gt(pairingCodes.expiresAt, now)))
      .returning({ userId: pairingCodes.userId });
    if (!consumed.length) throw new HttpError(400, 'invalid or expired pairing code');
    const userId = consumed[0]!.userId;
    const [dev] = await tx.insert(devices).values({ userId, name: deviceName, platform }).returning({ id: devices.id });
    const token = newToken('dev');
    await tx.insert(apiTokens).values({ userId, deviceId: dev!.id, kind: 'device', name: `device:${deviceName}`.slice(0, 120), tokenHash: sha256Hex(token), prefix: tokenPrefix(token) });
    const u = (await tx.select({ salt: users.accountSalt }).from(users).where(eq(users.id, userId)).limit(1))[0]!;
    return { deviceId: dev!.id, deviceToken: token, accountSalt: u.salt };
  });
}

export async function renameDevice(deps: Deps, userId: string, deviceId: string, name: string): Promise<void> {
  const r = await deps.db.update(devices).set({ name }).where(and(eq(devices.id, deviceId), eq(devices.userId, userId))).returning({ id: devices.id });
  if (!r.length) throw new HttpError(404, 'device not found');
}

// ---------- widget (read-only) tokens ----------

export async function createWidgetToken(deps: Deps, userId: string, name: string, expiresInDays?: number): Promise<{ id: string; token: string; prefix: string }> {
  const token = newToken('wid');
  const [t] = await deps.db
    .insert(apiTokens)
    .values({
      userId,
      kind: 'widget',
      name,
      tokenHash: sha256Hex(token),
      prefix: tokenPrefix(token),
      expiresAt: expiresInDays ? new Date(deps.now().getTime() + expiresInDays * 86400_000) : null,
    })
    .returning({ id: apiTokens.id });
  return { id: t!.id, token, prefix: tokenPrefix(token) };
}

export async function listTokens(deps: Deps, userId: string) {
  return deps.db
    .select({
      id: apiTokens.id,
      kind: apiTokens.kind,
      name: apiTokens.name,
      prefix: apiTokens.prefix,
      deviceId: apiTokens.deviceId,
      createdAt: apiTokens.createdAt,
      lastUsedAt: apiTokens.lastUsedAt,
      expiresAt: apiTokens.expiresAt,
      revokedAt: apiTokens.revokedAt,
    })
    .from(apiTokens)
    .where(eq(apiTokens.userId, userId))
    .orderBy(desc(apiTokens.createdAt));
}

export async function revokeToken(deps: Deps, userId: string, tokenId: string): Promise<void> {
  const r = await deps.db
    .update(apiTokens)
    .set({ revokedAt: deps.now() })
    .where(and(eq(apiTokens.id, tokenId), eq(apiTokens.userId, userId), eq(apiTokens.kind, 'widget'), isNull(apiTokens.revokedAt)))
    .returning({ id: apiTokens.id });
  if (!r.length) throw new HttpError(404, 'token not found');
}

// ---------- accounts ----------

export const AccountPatch = z
  .object({
    displayName: z.string().trim().min(1).max(120).nullable().optional(),
    favorite: z.boolean().optional(),
    hidden: z.boolean().optional(),
    sortOrder: z.number().int().min(0).max(100000).nullable().optional(),
    plan: z.string().trim().max(80).nullable().optional(),
  })
  .strict();

export async function patchAccount(deps: Deps, userId: string, accountId: string, patch: z.infer<typeof AccountPatch>): Promise<void> {
  const r = await deps.db
    .update(accounts)
    .set({ ...patch, updatedAt: deps.now() })
    .where(and(eq(accounts.id, accountId), eq(accounts.userId, userId)))
    .returning({ id: accounts.id });
  if (!r.length) throw new HttpError(404, 'account not found');
}

export async function reorderAccounts(deps: Deps, userId: string, ids: string[]): Promise<void> {
  await deps.db.transaction(async (tx) => {
    for (const [i, id] of ids.entries()) {
      await tx.update(accounts).set({ sortOrder: i }).where(and(eq(accounts.id, id), eq(accounts.userId, userId)));
    }
  });
}

export async function deleteAccount(deps: Deps, userId: string, accountId: string): Promise<void> {
  const r = await deps.db.delete(accounts).where(and(eq(accounts.id, accountId), eq(accounts.userId, userId))).returning({ id: accounts.id });
  if (!r.length) throw new HttpError(404, 'account not found');
}

export const SubscriptionBody = z
  .object({
    planName: z.string().trim().max(80).nullable().optional(),
    priceAmount: z.number().min(0).max(1_000_000).nullable().optional(),
    currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/).nullable().optional(),
    billingCycle: z.enum(['monthly', 'yearly', 'other']).nullable().optional(),
    renewsAt: z.iso.date().nullable().optional(),
    notes: z.string().max(500).nullable().optional(),
  })
  .strict();

export async function putSubscription(deps: Deps, userId: string, accountId: string, body: z.infer<typeof SubscriptionBody>): Promise<void> {
  const own = await deps.db.select({ id: accounts.id }).from(accounts).where(and(eq(accounts.id, accountId), eq(accounts.userId, userId))).limit(1);
  if (!own.length) throw new HttpError(404, 'account not found');
  const values = {
    planName: body.planName ?? null,
    priceAmount: body.priceAmount === null || body.priceAmount === undefined ? null : body.priceAmount.toFixed(2),
    currency: body.currency ?? null,
    billingCycle: body.billingCycle ?? null,
    renewsAt: body.renewsAt ?? null,
    notes: body.notes ?? null,
    updatedAt: deps.now(),
  };
  await deps.db.insert(subscriptions).values({ accountId, ...values }).onConflictDoUpdate({ target: subscriptions.accountId, set: values });
}

// ---------- settings & notification rules ----------

export const SettingsPatch = z
  .object({
    thresholds: z
      .object({ good: z.number().int().min(1).max(100), warn: z.number().int().min(0).max(99) })
      .refine((t) => t.warn < t.good, 'warn must be lower than good')
      .optional(),
    staleAfterMinutes: z.number().int().min(1).max(7 * 24 * 60).optional(),
    emailDisplay: z.enum(['masked', 'full']).optional(),
    retentionDays: z.number().int().min(1).max(3650).optional(),
  })
  .strict();

export async function patchSettings(deps: Deps, userId: string, patch: z.infer<typeof SettingsPatch>): Promise<void> {
  const u = (await deps.db.select({ settings: users.settings }).from(users).where(eq(users.id, userId)).limit(1))[0];
  if (!u) throw new HttpError(404, 'user not found');
  await deps.db.update(users).set({ settings: { ...u.settings, ...patch } }).where(eq(users.id, userId));
}

export const RuleBody = z
  .object({
    accountId: z.uuid().nullable().optional(),
    poolKey: z.string().max(120).nullable().optional(),
    thresholdPercent: z.number().int().min(1).max(99),
    channel: z.enum(['widget', 'desktop', 'web_push']).default('desktop'),
    enabled: z.boolean().default(true),
  })
  .strict();

export async function listRules(deps: Deps, userId: string) {
  return deps.db.select().from(notificationRules).where(eq(notificationRules.userId, userId));
}

export async function createRule(deps: Deps, userId: string, body: z.infer<typeof RuleBody>) {
  if (body.accountId) {
    const own = await deps.db.select({ id: accounts.id }).from(accounts).where(and(eq(accounts.id, body.accountId), eq(accounts.userId, userId))).limit(1);
    if (!own.length) throw new HttpError(404, 'account not found');
  }
  const [r] = await deps.db.insert(notificationRules).values({ userId, ...body, accountId: body.accountId ?? null, poolKey: body.poolKey ?? null }).returning();
  return r!;
}

export async function deleteRule(deps: Deps, userId: string, id: string) {
  const r = await deps.db.delete(notificationRules).where(and(eq(notificationRules.id, id), eq(notificationRules.userId, userId))).returning({ id: notificationRules.id });
  if (!r.length) throw new HttpError(404, 'rule not found');
}

// ---------- retention ----------

export async function cleanup(deps: Deps): Promise<Record<string, number>> {
  const now = deps.now();
  const out: Record<string, number> = {};
  const userRows = await deps.db.select({ id: users.id, settings: users.settings }).from(users);
  let snaps = 0;
  for (const u of userRows) {
    const days = u.settings?.retentionDays ?? deps.env.RETENTION_DAYS;
    const cutoff = new Date(now.getTime() - days * 86400_000);
    const r = await deps.db
      .delete(usageSnapshots)
      .where(
        and(
          lt(usageSnapshots.observedAt, cutoff),
          sql`${usageSnapshots.poolId} IN (SELECT ${quotaPools.id} FROM ${quotaPools} JOIN ${accounts} ON ${accounts.id} = ${quotaPools.accountId} WHERE ${accounts.userId} = ${u.id})`,
        ),
      )
      .returning({ id: usageSnapshots.id });
    snaps += r.length;
  }
  out.usageSnapshots = snaps;
  out.sessions = (await deps.db.delete(sessions).where(lt(sessions.expiresAt, now)).returning({ id: sessions.id })).length;
  out.pairingCodes = (
    await deps.db
      .delete(pairingCodes)
      .where(or(lt(pairingCodes.expiresAt, now), lt(pairingCodes.createdAt, new Date(now.getTime() - 86400_000))))
      .returning({ c: pairingCodes.codeHash })
  ).length;
  out.syncEvents = (await deps.db.delete(syncEvents).where(lt(syncEvents.receivedAt, new Date(now.getTime() - 30 * 86400_000))).returning({ id: syncEvents.id })).length;
  out.rateLimits = (await deps.db.delete(rateLimits).where(lt(rateLimits.windowStart, new Date(now.getTime() - 86400_000))).returning({ k: rateLimits.key })).length;
  return out;
}
