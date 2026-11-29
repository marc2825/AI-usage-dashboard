import { randomBytes } from 'node:crypto';
import { hostname } from 'node:os';
import { z } from 'zod';
import { ProviderId } from '@aiusage/core';
import { readJsonFile, writeJsonFile } from './fsutil.js';
import type { Paths } from './paths.js';

export const ADAPTER_IDS = ['codex', 'claude', 'antigravity', 'grok', 'manual', 'codexbar', 'openrouter'] as const;
export const AdapterId = z.enum(ADAPTER_IDS);
export type AdapterId = z.infer<typeof AdapterId>;

export const AccountConfig = z.object({
  /** Local, stable id chosen by the user (e.g. "openai-a"). */
  id: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/i, 'id: letters, digits, . _ - (max 64)'),
  adapter: AdapterId,
  label: z.string().min(1).max(120),
  /** Required for adapters that serve several providers (manual, codexbar). */
  provider: ProviderId.optional(),
  service: z.string().max(60).optional(),
  enabled: z.boolean().default(true),
  intervalSeconds: z.number().int().min(30).max(86400).optional(),
  /** Override the provider identity used for the cross-device fingerprint (e.g. an email). */
  identity: z.string().min(1).max(254).optional(),
  plan: z.string().max(80).optional(),
  /** What to share about the email with the cloud. Default: masked. */
  shareEmail: z.enum(['none', 'masked', 'full']).default('masked'),
  options: z.record(z.string(), z.unknown()).default({}),
});
export type AccountConfig = z.infer<typeof AccountConfig>;

export const CollectorConfig = z.object({
  version: z.literal(1).default(1),
  deviceName: z.string().min(1).max(120),
  /** Random per-installation salt used for fingerprints until the device is linked. */
  localSalt: z.string().regex(/^[a-f0-9]{64}$/),
  /** How often an unchanged value is re-sent so the server knows it is still current. */
  heartbeatSeconds: z.number().int().min(120).max(86400).default(900),
  /** Data older than this is shown as stale. */
  staleAfterSeconds: z.number().int().min(60).max(7 * 86400).default(1800),
  accounts: z.array(AccountConfig).default([]),
  cloud: z
    .object({
      url: z.url(),
      deviceId: z.uuid(),
      accountSalt: z.string().regex(/^[a-f0-9]{64}$/),
      linkedAt: z.string(),
    })
    .optional(),
  server: z
    .object({
      enabled: z.boolean().default(false),
      host: z.string().default('127.0.0.1'),
      port: z.number().int().min(1024).max(65535).default(47820),
    })
    .default({ enabled: false, host: '127.0.0.1', port: 47820 }),
  logLevel: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
});
export type CollectorConfig = z.infer<typeof CollectorConfig>;

/** Secrets live in a separate owner-only file so config.json can be shared for support. */
export const Secrets = z.object({
  deviceToken: z.string().optional(),
  localServerToken: z.string().optional(),
});
export type Secrets = z.infer<typeof Secrets>;

export function defaultConfig(): CollectorConfig {
  return CollectorConfig.parse({
    deviceName: hostname().slice(0, 60) || 'My PC',
    localSalt: randomBytes(32).toString('hex'),
    accounts: [],
  });
}

export function loadConfig(paths: Paths): CollectorConfig {
  const raw = readJsonFile<unknown>(paths.configFile);
  if (!raw) return defaultConfig();
  const parsed = CollectorConfig.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`Invalid config at ${paths.configFile}: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  }
  const ids = new Set<string>();
  for (const a of parsed.data.accounts) {
    if (ids.has(a.id)) throw new Error(`Duplicate account id "${a.id}" in ${paths.configFile}`);
    ids.add(a.id);
  }
  return parsed.data;
}

export function saveConfig(paths: Paths, config: CollectorConfig): void {
  writeJsonFile(paths.configFile, CollectorConfig.parse(config));
}

export function loadSecrets(paths: Paths, env: Record<string, string | undefined> = process.env): Secrets {
  const s = Secrets.safeParse(readJsonFile(paths.secretsFile) ?? {});
  const secrets = s.success ? s.data : {};
  if (env.AIUSAGE_DEVICE_TOKEN) secrets.deviceToken = env.AIUSAGE_DEVICE_TOKEN;
  return secrets;
}

export function saveSecrets(paths: Paths, secrets: Secrets): void {
  writeJsonFile(paths.secretsFile, secrets, { secret: true });
}

export function ensureLocalServerToken(paths: Paths): string {
  const secrets = loadSecrets(paths, {});
  if (!secrets.localServerToken) {
    secrets.localServerToken = `aiu_loc_${randomBytes(24).toString('base64url')}`;
    saveSecrets(paths, secrets);
  }
  return secrets.localServerToken;
}
