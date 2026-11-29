/**
 * Database schema. Every user-owned row carries `user_id` (directly or via its
 * account) and every query is scoped by it. No credentials of AI services are
 * stored anywhere; only normalized usage numbers and minimal metadata.
 */
import { sql } from 'drizzle-orm';
import {
  bigserial,
  boolean,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

export interface UserSettings {
  thresholds?: { good: number; warn: number };
  staleAfterMinutes?: number;
  emailDisplay?: 'masked' | 'full';
  retentionDays?: number;
}

export const users = pgTable('users', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  email: text('email').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  /** Per-user HMAC salt handed to the user's devices for account fingerprints. */
  accountSalt: text('account_salt').notNull(),
  settings: jsonb('settings').$type<UserSettings>().notNull().default({}),
  createdAt: ts('created_at').notNull().defaultNow(),
  lastLoginAt: ts('last_login_at'),
});

export const sessions = pgTable(
  'sessions',
  {
    /** sha256 of the cookie value; the raw value is never stored. */
    id: text('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: ts('created_at').notNull().defaultNow(),
    expiresAt: ts('expires_at').notNull(),
    lastUsedAt: ts('last_used_at'),
    userAgent: text('user_agent'),
  },
  (t) => [index('sessions_user_idx').on(t.userId)],
);

export const devices = pgTable(
  'devices',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    platform: text('platform'),
    collectorVersion: text('collector_version'),
    createdAt: ts('created_at').notNull().defaultNow(),
    lastSeenAt: ts('last_seen_at'),
    lastSyncAt: ts('last_sync_at'),
    intervalSeconds: integer('interval_seconds'),
    lifecycle: text('lifecycle'),
    lastResumeGapSeconds: integer('last_resume_gap_seconds'),
    clockSkewSeconds: integer('clock_skew_seconds'),
    revokedAt: ts('revoked_at'),
  },
  (t) => [index('devices_user_idx').on(t.userId)],
);

export const apiTokens = pgTable(
  'api_tokens',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    deviceId: uuid('device_id').references(() => devices.id, { onDelete: 'cascade' }),
    /** device: may only write usage for its device. widget: read-only. */
    kind: text('kind').$type<'device' | 'widget'>().notNull(),
    name: text('name').notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    prefix: text('prefix').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
    lastUsedAt: ts('last_used_at'),
    expiresAt: ts('expires_at'),
    revokedAt: ts('revoked_at'),
  },
  (t) => [index('api_tokens_user_idx').on(t.userId)],
);

export const pairingCodes = pgTable('pairing_codes', {
  codeHash: text('code_hash').primaryKey(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  deviceNameHint: text('device_name_hint'),
  createdAt: ts('created_at').notNull().defaultNow(),
  expiresAt: ts('expires_at').notNull(),
  usedAt: ts('used_at'),
});

export const accounts = pgTable(
  'accounts',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    provider: text('provider').notNull(),
    service: text('service'),
    /** HMAC fingerprint of the provider identity; dedupes the same account across devices. */
    fingerprint: text('fingerprint').notNull(),
    identityKind: text('identity_kind').notNull(),
    /** Label reported by collectors (last write wins). */
    label: text('label').notNull(),
    /** User override from the dashboard; collectors never change it. */
    displayName: text('display_name'),
    plan: text('plan'),
    emailMasked: text('email_masked'),
    email: text('email'),
    favorite: boolean('favorite').notNull().default(false),
    hidden: boolean('hidden').notNull().default(false),
    sortOrder: integer('sort_order'),
    models: jsonb('models').$type<string[]>(),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('accounts_user_fp_uq').on(t.userId, t.provider, t.fingerprint), index('accounts_user_idx').on(t.userId)],
);

export const accountDevices = pgTable(
  'account_devices',
  {
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    deviceId: uuid('device_id')
      .notNull()
      .references(() => devices.id, { onDelete: 'cascade' }),
    status: text('status').notNull(),
    errorCode: text('error_code'),
    errorMessage: text('error_message'),
    checkedAt: ts('checked_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.accountId, t.deviceId] })],
);

export const subscriptions = pgTable('subscriptions', {
  accountId: uuid('account_id')
    .primaryKey()
    .references(() => accounts.id, { onDelete: 'cascade' }),
  planName: text('plan_name'),
  priceAmount: numeric('price_amount', { precision: 12, scale: 2 }),
  currency: text('currency'),
  billingCycle: text('billing_cycle').$type<'monthly' | 'yearly' | 'other'>(),
  renewsAt: date('renews_at', { mode: 'string' }),
  notes: text('notes'),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const quotaPools = pgTable(
  'quota_pools',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    label: text('label').notNull(),
    unit: text('unit').notNull(),
    windowKind: text('window_kind').notNull(),
    windowSeconds: integer('window_seconds'),
    models: jsonb('models').$type<string[]>(),
    sharedWith: jsonb('shared_with').$type<string[]>(),
    parentKey: text('parent_key'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('quota_pools_account_key_uq').on(t.accountId, t.key)],
);

export interface SourceJson {
  adapter: string;
  method: string;
  detail?: string;
  clientVersion?: string;
}

/** Latest value per pool (conflict resolution: newest observed_at wins). */
export const poolLatest = pgTable('pool_latest', {
  poolId: uuid('pool_id')
    .primaryKey()
    .references(() => quotaPools.id, { onDelete: 'cascade' }),
  snapshotId: uuid('snapshot_id').notNull(),
  deviceId: uuid('device_id'),
  observedAt: ts('observed_at').notNull(),
  receivedAt: ts('received_at').notNull(),
  used: doublePrecision('used'),
  limit: doublePrecision('limit'),
  remaining: doublePrecision('remaining'),
  usedPercent: doublePrecision('used_percent'),
  status: text('status').notNull(),
  resetsAt: ts('resets_at'),
  resetText: text('reset_text'),
  source: jsonb('source').$type<SourceJson>().notNull(),
  confidence: text('confidence').notNull(),
});

/** History (UsageSnapshot). */
export const usageSnapshots = pgTable(
  'usage_snapshots',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    poolId: uuid('pool_id')
      .notNull()
      .references(() => quotaPools.id, { onDelete: 'cascade' }),
    snapshotId: uuid('snapshot_id').notNull(),
    deviceId: uuid('device_id'),
    observedAt: ts('observed_at').notNull(),
    receivedAt: ts('received_at').notNull(),
    used: doublePrecision('used'),
    limit: doublePrecision('limit'),
    remaining: doublePrecision('remaining'),
    usedPercent: doublePrecision('used_percent'),
    status: text('status').notNull(),
    resetsAt: ts('resets_at'),
    confidence: text('confidence').notNull(),
    sourceAdapter: text('source_adapter').notNull(),
  },
  (t) => [uniqueIndex('usage_snapshots_pool_snap_uq').on(t.poolId, t.snapshotId), index('usage_snapshots_pool_time_idx').on(t.poolId, t.observedAt)],
);

export const syncEvents = pgTable(
  'sync_events',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    deviceId: uuid('device_id')
      .notNull()
      .references(() => devices.id, { onDelete: 'cascade' }),
    batchId: uuid('batch_id').notNull(),
    receivedAt: ts('received_at').notNull().defaultNow(),
    accountCount: integer('account_count').notNull(),
    snapshotCount: integer('snapshot_count').notNull(),
    accepted: integer('accepted').notNull().default(0),
    ignoredOlder: integer('ignored_older').notNull().default(0),
    clockSkewSeconds: integer('clock_skew_seconds'),
  },
  (t) => [uniqueIndex('sync_events_device_batch_uq').on(t.deviceId, t.batchId), index('sync_events_user_time_idx').on(t.userId, t.receivedAt)],
);

export const notificationRules = pgTable('notification_rules', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  accountId: uuid('account_id').references(() => accounts.id, { onDelete: 'cascade' }),
  poolKey: text('pool_key'),
  /** Notify when remaining % drops below this value. */
  thresholdPercent: integer('threshold_percent').notNull(),
  channel: text('channel').$type<'widget' | 'desktop' | 'web_push'>().notNull().default('desktop'),
  enabled: boolean('enabled').notNull().default(true),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const rateLimits = pgTable('rate_limits', {
  key: text('key').primaryKey(),
  windowStart: ts('window_start').notNull(),
  count: integer('count').notNull(),
});
