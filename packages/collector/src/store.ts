/**
 * Local persistent state:
 *  - state.json: latest pool snapshot per account (+ status, schedule, adapter state)
 *  - outbox.ndjson: pool snapshots waiting to be synced (survives offline periods)
 *  - history.ndjson: capped local history (for local-only mode)
 */
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import type { AccountStatus, CollectError, DeviceLifecycle, PoolSnapshot } from '@aiusage/core';
import type { Identity, PoolObservation } from './adapters/types.js';
import { readJsonFile, writeFileAtomic, writeJsonFile } from './fsutil.js';
import type { Paths } from './paths.js';

export interface AccountState {
  accountId: string;
  provider: string;
  service: string | null;
  label: string;
  identity: Identity;
  status: AccountStatus;
  error: CollectError | null;
  notes: string[];
  checkedAt: string | null;
  lastSuccessAt: string | null;
  failures: number;
  nextRunAt: string | null;
  pools: Record<string, PoolSnapshot>;
  /** poolKey -> observedAt of the last snapshot queued for sync */
  lastQueued: Record<string, string>;
  adapterState: Record<string, unknown>;
}

export interface StoreFile {
  version: 1;
  accounts: Record<string, AccountState>;
  daemon?: { running: boolean; pid: number; startedAt: string; lastTickAt?: string };
  pendingLifecycle?: DeviceLifecycle;
  resumedAfterSeconds?: number;
  sync?: { lastAttemptAt?: string; lastOkAt?: string; error?: string | null; failures?: number; nextAttemptAt?: string; lastHeartbeatAt?: string };
}

export interface OutboxEntry {
  accountId: string;
  snapshot: PoolSnapshot;
}

const MAX_OUTBOX = 5000;
const MAX_HISTORY_BYTES = 8 * 1024 * 1024;
const POOL_TTL_MS = 14 * 86400_000;

export function emptyStore(): StoreFile {
  return { version: 1, accounts: {} };
}

export function loadStore(paths: Paths): StoreFile {
  const s = readJsonFile<StoreFile>(paths.stateFile);
  return s && s.version === 1 && s.accounts ? s : emptyStore();
}

export function saveStore(paths: Paths, store: StoreFile): void {
  writeJsonFile(paths.stateFile, store);
}

/** Re-read, apply a mutation and write (reduces lost updates between CLI and daemon). */
export function updateStore(paths: Paths, mutate: (s: StoreFile) => void): StoreFile {
  const s = loadStore(paths);
  mutate(s);
  saveStore(paths, s);
  return s;
}

export function newAccountState(accountId: string, provider: string, service: string | null, label: string): AccountState {
  return {
    accountId,
    provider,
    service,
    label,
    identity: {},
    status: 'no_data',
    error: null,
    notes: [],
    checkedAt: null,
    lastSuccessAt: null,
    failures: 0,
    nextRunAt: null,
    pools: {},
    lastQueued: {},
    adapterState: {},
  };
}

function sameValues(a: PoolObservation, b: PoolObservation): boolean {
  return (
    a.usedPercent === b.usedPercent &&
    a.used === b.used &&
    a.limit === b.limit &&
    a.remaining === b.remaining &&
    a.status === b.status &&
    (a.resetsAt ?? null) === (b.resetsAt ?? null) &&
    a.label === b.label
  );
}

/**
 * Merge new pool observations into the account state.
 * - An older observation never replaces a newer one (multiple sources per pool).
 * - A missing reset time is carried over from the previous value of the same window
 *   when it is still in the future and usage did not decrease (same window).
 * Returns the snapshots that must be queued for sync.
 */
export function mergePools(state: AccountState, pools: PoolObservation[], now: Date, heartbeatSeconds: number): PoolSnapshot[] {
  const queued: PoolSnapshot[] = [];
  for (const p of pools) {
    const prev = state.pools[p.key];
    if (prev && prev.observedAt > p.observedAt) continue;
    if (prev && prev.observedAt === p.observedAt && sameValues(prev, p)) continue;
    const next: PoolObservation = { ...p };
    if (!next.resetsAt && prev?.resetsAt && new Date(prev.resetsAt).getTime() > now.getTime() && prev.unit === next.unit) {
      const pu = prev.usedPercent ?? -1;
      const nu = next.usedPercent ?? -1;
      if (nu >= pu) {
        next.resetsAt = prev.resetsAt;
        next.resetText = null;
      }
    }
    const snapshot: PoolSnapshot = { ...next, snapshotId: randomUUID() };
    const changed = !prev || !sameValues(prev, next);
    state.pools[p.key] = snapshot;
    const lastQ = state.lastQueued[p.key];
    const due = !lastQ || new Date(next.observedAt).getTime() - new Date(lastQ).getTime() >= heartbeatSeconds * 1000;
    if (changed || due) {
      state.lastQueued[p.key] = next.observedAt;
      queued.push(snapshot);
    }
  }
  // Drop pools that have not been observed for a long time (e.g. removed by the provider).
  for (const [k, v] of Object.entries(state.pools)) {
    if (now.getTime() - new Date(v.observedAt).getTime() > POOL_TTL_MS) {
      delete state.pools[k];
      delete state.lastQueued[k];
    }
  }
  return queued;
}

export function appendOutbox(paths: Paths, entries: OutboxEntry[]): void {
  if (!entries.length) return;
  mkdirSync(dirname(paths.outboxFile), { recursive: true });
  appendFileSync(paths.outboxFile, entries.map((e) => JSON.stringify(e)).join('\n') + '\n');
  appendHistory(paths, entries);
  // Cap the outbox; newest entries (the latest values) are always kept.
  const all = readOutbox(paths);
  if (all.length > MAX_OUTBOX) writeOutbox(paths, all.slice(all.length - MAX_OUTBOX));
}

export function readOutbox(paths: Paths): OutboxEntry[] {
  if (!existsSync(paths.outboxFile)) return [];
  const out: OutboxEntry[] = [];
  for (const line of readFileSync(paths.outboxFile, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line) as OutboxEntry;
      if (e?.accountId && e?.snapshot?.snapshotId) out.push(e);
    } catch {
      /* skip corrupt line */
    }
  }
  return out;
}

export function writeOutbox(paths: Paths, entries: OutboxEntry[]): void {
  writeFileAtomic(paths.outboxFile, entries.length ? entries.map((e) => JSON.stringify(e)).join('\n') + '\n' : '');
}

/** Remove acknowledged snapshots from the outbox. */
export function ackOutbox(paths: Paths, snapshotIds: Set<string>): number {
  const all = readOutbox(paths);
  const rest = all.filter((e) => !snapshotIds.has(e.snapshot.snapshotId));
  writeOutbox(paths, rest);
  return rest.length;
}

function appendHistory(paths: Paths, entries: OutboxEntry[]): void {
  try {
    if (existsSync(paths.historyFile) && statSync(paths.historyFile).size > MAX_HISTORY_BYTES) {
      const lines = readFileSync(paths.historyFile, 'utf8').split('\n');
      writeFileAtomic(paths.historyFile, lines.slice(Math.floor(lines.length / 2)).join('\n'));
    }
    appendFileSync(paths.historyFile, entries.map((e) => JSON.stringify({ a: e.accountId, k: e.snapshot.key, t: e.snapshot.observedAt, u: e.snapshot.usedPercent, r: e.snapshot.remaining })).join('\n') + '\n');
  } catch {
    /* history is best effort */
  }
}
