/**
 * Shared, provider-agnostic data model.
 *
 * Design rules (see docs/architecture.md):
 * - "Unknown" is always `null`, never `0`. A known zero stays `0`.
 * - Values with different units are never summed. Every pool carries its own unit.
 * - Every pool snapshot carries its own `observedAt` (when the provider data was
 *   observed), which is the only timestamp used for freshness and conflict
 *   resolution. It is not the time the collector or server received it.
 * - Nothing here may hold credentials, prompts, conversation text or source code.
 *   Schemas are `.strict()` so unknown fields are rejected at the API boundary.
 */
import { z } from 'zod';

/** Short free-text field (labels, plan names). */
const label = z.string().trim().min(1).max(120);
const shortText = z.string().max(300);
const isoDate = z.iso.datetime({ offset: true });
const key = z
  .string()
  .min(1)
  .max(120)
  .regex(/^[a-z0-9][a-z0-9._:\-]*$/i, 'keys may contain letters, digits, . _ : -');

export const ProviderId = z.enum([
  'openai',
  'anthropic',
  'google',
  'xai',
  'openrouter',
  'github',
  'cursor',
  'other',
]);
export type ProviderId = z.infer<typeof ProviderId>;

/** Unit of `used` / `limit` / `remaining`. `percent` means only relative values are known. */
export const QuotaUnit = z.enum([
  'percent',
  'requests',
  'messages',
  'tokens',
  'credits',
  'usd',
  'compute',
  'unknown',
]);
export type QuotaUnit = z.infer<typeof QuotaUnit>;

/**
 * How the window resets.
 * - rolling: e.g. 5h rolling session window (windowSeconds set)
 * - daily / weekly / monthly: calendar-ish windows (resetsAt is authoritative)
 * - billing_period: tied to subscription billing cycle
 * - none: balances that never reset (prepaid credits)
 * - dynamic: provider adjusts limits dynamically / compute based
 * - unknown: window not reported
 */
export const WindowKind = z.enum([
  'rolling',
  'daily',
  'weekly',
  'monthly',
  'billing_period',
  'none',
  'dynamic',
  'unknown',
]);
export type WindowKind = z.infer<typeof WindowKind>;

/**
 * Trust level of a value.
 * - official: documented official API / CLI / machine-readable output
 * - official_unstable: produced by an official client but the format is
 *   undocumented or marked experimental
 * - manual: typed in by the user
 * - imported: taken from another tool's output (e.g. CodexBar JSON)
 * - estimated: derived/projection — never shown as a measured value
 */
export const Confidence = z.enum(['official', 'official_unstable', 'manual', 'imported', 'estimated']);
export type Confidence = z.infer<typeof Confidence>;

export const SourceMethod = z.enum([
  'official_api',
  'official_cli',
  'official_output',
  'local_log',
  'manual',
  'import',
]);
export type SourceMethod = z.infer<typeof SourceMethod>;

export const Source = z
  .object({
    /** Adapter id, e.g. `codex`, `claude`. */
    adapter: key,
    method: SourceMethod,
    /** Sub-source, e.g. `app-server`, `statusline`, `usage-probe`. */
    detail: z.string().max(60).optional(),
    /** Version of the official client that produced the value, if known. */
    clientVersion: z.string().max(40).optional(),
  })
  .strict();
export type Source = z.infer<typeof Source>;

/** Value availability of a pool. Exhaustion is derived from numbers, not stored here. */
export const PoolStatus = z.enum(['ok', 'unknown', 'unlimited', 'unavailable']);
export type PoolStatus = z.infer<typeof PoolStatus>;

const nonNegative = z.number().finite().min(0);
const nullableNumber = nonNegative.nullable().optional();

/**
 * Definition + one observation of a quota pool (usage window / credit balance).
 * A pool is identified by `key` within an account. Different adapters that see the
 * same quota MUST use the same key so the value is never double counted.
 */
export const PoolSnapshot = z
  .object({
    /** Client generated UUID; used for idempotent sync. */
    snapshotId: z.uuid(),
    key,
    label,
    unit: QuotaUnit,
    windowKind: WindowKind,
    /** Length of a rolling window in seconds (e.g. 18000 for 5h). */
    windowSeconds: z.number().int().positive().max(400 * 24 * 3600).nullable().optional(),
    /** Models this pool applies to (empty/undefined = all models of the account). */
    models: z.array(z.string().max(80)).max(50).optional(),
    /** Services / surfaces sharing this pool, e.g. ["claude.ai","claude-code"]. */
    sharedWith: z.array(z.string().max(60)).max(20).optional(),
    /** Pool that caps this one (e.g. Fable share inside the weekly limit). Never summed. */
    parentKey: key.nullable().optional(),
    used: nullableNumber,
    limit: nullableNumber,
    remaining: nullableNumber,
    /** 0..100 (may exceed 100 for overage). null = unknown. */
    usedPercent: z.number().finite().min(0).max(10_000).nullable().optional(),
    status: PoolStatus,
    resetsAt: isoDate.nullable().optional(),
    /** Human readable reset text when an absolute time could not be parsed. */
    resetText: z.string().max(120).nullable().optional(),
    observedAt: isoDate,
    source: Source,
    confidence: Confidence,
  })
  .strict();
export type PoolSnapshot = z.infer<typeof PoolSnapshot>;

/** Outcome of the latest collection attempt for an account. */
export const AccountStatus = z.enum([
  'ok',
  'auth_required',
  'not_installed',
  'no_data',
  'error',
  'unsupported',
  'disabled',
]);
export type AccountStatus = z.infer<typeof AccountStatus>;

export const ErrorCode = z.enum([
  'auth_required',
  'not_installed',
  'timeout',
  'parse_error',
  'network',
  'rate_limited',
  'process_failed',
  'unsupported',
  'config',
  'unknown',
]);
export type ErrorCode = z.infer<typeof ErrorCode>;

export const CollectError = z
  .object({ code: ErrorCode, message: shortText })
  .strict();
export type CollectError = z.infer<typeof CollectError>;

/** Hex fingerprint: HMAC(user salt, provider + stable provider identity). */
export const Fingerprint = z.string().regex(/^[a-f0-9]{16,64}$/);

export const SyncAccount = z
  .object({
    fingerprint: Fingerprint,
    /** `provider`: fingerprint derived from provider identity (merges across devices).
     *  `local`: device-local fallback (does not merge across devices). */
    identityKind: z.enum(['provider', 'local']),
    provider: ProviderId,
    service: z.string().max(60).optional(),
    /** Default display label. The server keeps user edits. */
    label,
    plan: z.string().max(80).nullable().optional(),
    emailMasked: z.string().max(120).nullable().optional(),
    /** Only sent when the user opted in to share full email addresses. */
    email: z.email().max(254).nullable().optional(),
    status: AccountStatus,
    error: CollectError.nullable().optional(),
    /** Time of the latest collection attempt (success or failure). */
    checkedAt: isoDate,
    pools: z.array(PoolSnapshot).max(64),
  })
  .strict();
export type SyncAccount = z.infer<typeof SyncAccount>;

export const DeviceLifecycle = z.enum(['running', 'stopping', 'resumed', 'restarted_after_crash']);
export type DeviceLifecycle = z.infer<typeof DeviceLifecycle>;

export const SyncRequest = z
  .object({
    batchId: z.uuid(),
    sentAt: isoDate,
    collector: z
      .object({
        version: z.string().max(40),
        platform: z.enum(['win32', 'darwin', 'linux', 'wsl', 'other']),
      })
      .strict(),
    /** Collector interval, used by the server to decide when a device is offline. */
    intervalSeconds: z.number().int().min(30).max(24 * 3600),
    lifecycle: DeviceLifecycle.default('running'),
    /** Seconds of wall clock gap detected since the previous tick (sleep/hibernate). */
    resumedAfterSeconds: z.number().int().min(0).max(366 * 24 * 3600).optional(),
    accounts: z.array(SyncAccount).max(200),
  })
  .strict();
export type SyncRequest = z.infer<typeof SyncRequest>;
export type SyncRequestInput = z.input<typeof SyncRequest>;

export const SyncResponse = z
  .object({
    ok: z.boolean(),
    batchId: z.uuid(),
    serverTime: isoDate,
    duplicate: z.boolean(),
    accepted: z.number().int(),
    ignoredOlder: z.number().int(),
    accounts: z.number().int(),
    clockSkewSeconds: z.number(),
  })
  .strict();
export type SyncResponse = z.infer<typeof SyncResponse>;

export const PairRequest = z
  .object({
    code: z.string().trim().min(6).max(32),
    deviceName: label,
    platform: z.enum(['win32', 'darwin', 'linux', 'wsl', 'other']),
  })
  .strict();
export type PairRequest = z.infer<typeof PairRequest>;

export const PairResponse = z
  .object({
    deviceId: z.uuid(),
    deviceToken: z.string(),
    accountSalt: z.string().regex(/^[a-f0-9]{64}$/),
    serverTime: isoDate,
  })
  .strict();
export type PairResponse = z.infer<typeof PairResponse>;
