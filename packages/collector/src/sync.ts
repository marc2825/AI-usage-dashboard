/**
 * Cloud sync: pushes normalized usage snapshots (never credentials) to the
 * AI Usage Dashboard backend with idempotent batches and retry/backoff.
 */
import { randomUUID } from 'node:crypto';
import {
  PairResponse,
  SyncRequest,
  SyncResponse,
  safeErrorMessage,
  type PoolSnapshot,
  type SyncAccount,
  type SyncRequestInput,
} from '@aiusage/core';
import { loadSecrets, saveConfig, saveSecrets, type CollectorConfig } from './config.js';
import { resolveIdentity } from './identity.js';
import type { Logger } from './log.js';
import { detectPlatform, VERSION, type Paths } from './paths.js';
import { ackOutbox, appendOutbox, readOutbox, updateStore, type StoreFile } from './store.js';

export interface SyncDeps {
  paths: Paths;
  config: CollectorConfig;
  log: Logger;
  fetch?: typeof fetch;
  now?: () => Date;
}

export interface SyncResult {
  ok: boolean;
  skipped?: string;
  requests: number;
  sentSnapshots: number;
  remaining: number;
  error?: string;
  revoked?: boolean;
}

const MAX_POOLS_PER_ACCOUNT = 64;
const MAX_SNAPSHOTS_PER_REQUEST = 400;
const MAX_REQUESTS = 10;

/** Build one sync request from the store and (part of) the outbox. Exported for tests. */
export function buildSyncRequest(
  config: CollectorConfig,
  store: StoreFile,
  outbox: Array<{ accountId: string; snapshot: PoolSnapshot }>,
  now: Date,
): { body: SyncRequestInput; included: Set<string> } {
  const byAccount = new Map<string, PoolSnapshot[]>();
  const included = new Set<string>();
  let count = 0;
  for (const e of outbox) {
    if (count >= MAX_SNAPSHOTS_PER_REQUEST) break;
    const list = byAccount.get(e.accountId) ?? [];
    if (list.length >= MAX_POOLS_PER_ACCOUNT) continue;
    list.push(e.snapshot);
    byAccount.set(e.accountId, list);
    included.add(e.snapshot.snapshotId);
    count++;
  }
  const accounts: SyncAccount[] = [];
  for (const account of config.accounts) {
    if (!account.enabled) continue;
    const st = store.accounts[account.id];
    if (!st) continue;
    const id = resolveIdentity(config, account, st);
    accounts.push({
      fingerprint: id.fingerprint,
      identityKind: id.identityKind,
      provider: st.provider as SyncAccount['provider'],
      ...(st.service ? { service: st.service } : {}),
      label: account.label,
      plan: st.identity.plan ?? account.plan ?? null,
      emailMasked: id.emailMasked,
      email: id.email,
      status: st.status,
      error: st.error,
      checkedAt: st.checkedAt ?? now.toISOString(),
      pools: byAccount.get(account.id) ?? [],
    });
  }
  // Snapshots of accounts that were removed from the config are dropped.
  for (const [accId, list] of byAccount) {
    if (!config.accounts.some((a) => a.id === accId && a.enabled)) for (const s of list) included.add(s.snapshotId);
  }
  const body: SyncRequestInput = {
    batchId: randomUUID(),
    sentAt: now.toISOString(),
    collector: { version: VERSION, platform: detectPlatform() },
    intervalSeconds: config.heartbeatSeconds,
    lifecycle: store.pendingLifecycle ?? 'running',
    ...(store.resumedAfterSeconds ? { resumedAfterSeconds: store.resumedAfterSeconds } : {}),
    accounts,
  };
  return { body, included };
}

function backoffSeconds(failures: number): number {
  return Math.min(60 * 2 ** Math.min(failures, 7), 3600);
}

export async function syncNow(deps: SyncDeps, opts: { force?: boolean; lifecycle?: 'stopping' } = {}): Promise<SyncResult> {
  const now = deps.now ?? (() => new Date());
  const doFetch = deps.fetch ?? fetch;
  const cloud = deps.config.cloud;
  const token = loadSecrets(deps.paths).deviceToken;
  if (!cloud || !token) return { ok: false, skipped: 'not linked (run `aiusage cloud link`)', requests: 0, sentSnapshots: 0, remaining: readOutbox(deps.paths).length };
  let store!: StoreFile;
  updateStore(deps.paths, (s) => {
    store = s;
  });
  if (!opts.force && store.sync?.nextAttemptAt && new Date(store.sync.nextAttemptAt).getTime() > now().getTime()) {
    return { ok: false, skipped: 'backing off', requests: 0, sentSnapshots: 0, remaining: readOutbox(deps.paths).length };
  }
  let requests = 0;
  let sent = 0;
  let remaining = 0;
  try {
    do {
      const outbox = readOutbox(deps.paths);
      const { body, included } = buildSyncRequest(deps.config, store, outbox, now());
      if (opts.lifecycle) body.lifecycle = opts.lifecycle;
      const parsed = SyncRequest.parse(body); // never send anything outside the schema
      const res = await doFetch(new URL('/api/v1/sync', cloud.url), {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify(parsed),
        signal: AbortSignal.timeout(20_000),
      });
      requests++;
      if (res.status === 401 || res.status === 403) {
        const msg = 'device token rejected by server (revoked?). Run `aiusage cloud link` again.';
        updateStore(deps.paths, (s) => {
          s.sync = { ...s.sync, lastAttemptAt: now().toISOString(), error: msg, failures: (s.sync?.failures ?? 0) + 1, nextAttemptAt: new Date(now().getTime() + 3600_000).toISOString() };
        });
        return { ok: false, requests, sentSnapshots: sent, remaining: outbox.length, error: msg, revoked: true };
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const ack = SyncResponse.safeParse(await res.json());
      if (!ack.success || !ack.data.ok) throw new Error('unexpected sync response');
      remaining = ackOutbox(deps.paths, included);
      sent += included.size;
      updateStore(deps.paths, (s) => {
        s.sync = { lastAttemptAt: now().toISOString(), lastOkAt: now().toISOString(), error: null, failures: 0, lastHeartbeatAt: now().toISOString() };
        delete s.pendingLifecycle;
        delete s.resumedAfterSeconds;
        store = s;
      });
      if (included.size === 0) break;
    } while (remaining > 0 && requests < MAX_REQUESTS);
    deps.log.info('sync ok', { requests, sent, remaining });
    return { ok: true, requests, sentSnapshots: sent, remaining };
  } catch (err) {
    const msg = safeErrorMessage(err);
    updateStore(deps.paths, (s) => {
      const failures = (s.sync?.failures ?? 0) + 1;
      s.sync = { ...s.sync, lastAttemptAt: now().toISOString(), error: msg, failures, nextAttemptAt: new Date(now().getTime() + backoffSeconds(failures) * 1000).toISOString() };
    });
    deps.log.warn('sync failed', { error: msg });
    return { ok: false, requests, sentSnapshots: sent, remaining: readOutbox(deps.paths).length, error: msg };
  }
}

/** Exchange a one-time pairing code (shown in the dashboard) for a device token. */
export async function linkDevice(
  deps: { paths: Paths; config: CollectorConfig; fetch?: typeof fetch },
  serverUrl: string,
  code: string,
  deviceName?: string,
): Promise<CollectorConfig> {
  const url = new URL('/api/v1/devices/pair', serverUrl);
  if (url.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
    throw new Error('Refusing to link over plain HTTP. Use https:// (http is only allowed for localhost).');
  }
  const res = await (deps.fetch ?? fetch)(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code: code.trim(), deviceName: (deviceName ?? deps.config.deviceName).slice(0, 120), platform: detectPlatform() }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) {
    let detail = '';
    try {
      detail = ((await res.json()) as { error?: string }).error ?? '';
    } catch {
      /* ignore */
    }
    throw new Error(`Pairing failed: HTTP ${res.status} ${detail}`.trim());
  }
  const pair = PairResponse.parse(await res.json());
  const secrets = loadSecrets(deps.paths, {});
  secrets.deviceToken = pair.deviceToken;
  saveSecrets(deps.paths, secrets);
  const config: CollectorConfig = {
    ...deps.config,
    deviceName: deviceName ?? deps.config.deviceName,
    cloud: { url: new URL(serverUrl).origin, deviceId: pair.deviceId, accountSalt: pair.accountSalt, linkedAt: new Date().toISOString() },
  };
  saveConfig(deps.paths, config);
  // Fingerprints change with the new salt: queue the latest values so the server gets them.
  const entries: Array<{ accountId: string; snapshot: PoolSnapshot }> = [];
  updateStore(deps.paths, (s) => {
    for (const st of Object.values(s.accounts)) {
      for (const snap of Object.values(st.pools)) {
        entries.push({ accountId: st.accountId, snapshot: snap });
        st.lastQueued[snap.key] = snap.observedAt;
      }
    }
  });
  appendOutbox(deps.paths, entries);
  return config;
}
