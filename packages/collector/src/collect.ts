import { safeErrorMessage } from '@aiusage/core';
import { getAdapter } from './adapters/index.js';
import type { AdapterContext, Observation, ProcessApi } from './adapters/types.js';
import type { AccountConfig, CollectorConfig } from './config.js';
import type { Logger } from './log.js';
import type { Paths } from './paths.js';
import { resolveCommand, runCommand, spawnResolved } from './process.js';
import { appendOutbox, mergePools, newAccountState, updateStore, type AccountState, type OutboxEntry } from './store.js';

export const defaultProcessApi: ProcessApi = {
  resolve: (name, args) => resolveCommand(name, args),
  run: (cmd, opts) => runCommand(cmd, opts),
  spawn: (cmd, opts) => spawnResolved(cmd, { env: opts.env, cwd: opts.cwd, stdio: ['pipe', 'pipe', 'pipe'] }),
};

export interface CollectDeps {
  paths: Paths;
  config: CollectorConfig;
  log: Logger;
  env?: NodeJS.ProcessEnv;
  proc?: ProcessApi;
  fetch?: typeof fetch;
  now?: () => Date;
}

const COLLECT_TIMEOUT_MS = 150_000;

export function intervalFor(account: AccountConfig): number {
  const a = getAdapter(account.adapter);
  return Math.max(account.intervalSeconds ?? a.defaultIntervalSeconds, a.minIntervalSeconds);
}

/** Next run time with backoff for failures. */
export function nextRunDelaySeconds(account: AccountConfig, state: Pick<AccountState, 'status' | 'failures'>, rand = Math.random): number {
  const base = intervalFor(account);
  let d: number;
  if (state.status === 'ok' || state.status === 'no_data') d = base;
  else if (state.status === 'auth_required' || state.status === 'not_installed' || state.status === 'unsupported') d = Math.max(base, 1800);
  else d = Math.min(base * 2 ** Math.min(state.failures, 6), 6 * 3600);
  const jitter = 1 + (rand() * 0.2 - 0.1);
  return Math.max(30, Math.round(d * jitter));
}

async function withTimeout<T>(p: Promise<T>, ms: number, onTimeout: () => T): Promise<T> {
  let t: NodeJS.Timeout | undefined;
  const timeout = new Promise<T>((resolve) => {
    t = setTimeout(() => resolve(onTimeout()), ms);
  });
  try {
    return await Promise.race([p, timeout]);
  } finally {
    clearTimeout(t);
  }
}

/** Collect one account, merge results into the store and queue changed snapshots. */
export async function collectAccount(account: AccountConfig, deps: CollectDeps, opts: { force?: boolean } = {}): Promise<AccountState> {
  const now = deps.now ?? (() => new Date());
  const adapter = getAdapter(account.adapter);
  const provider = adapter.provider ?? account.provider ?? 'other';
  const service = account.service ?? adapter.service ?? null;
  const log = deps.log.child(account.id);
  let current: AccountState | undefined;
  updateStore(deps.paths, (s) => {
    current = s.accounts[account.id];
  });
  const adapterState: Record<string, unknown> = { ...(current?.adapterState ?? {}) };
  const ctx: AdapterContext = {
    account,
    paths: deps.paths,
    now,
    log,
    env: deps.env ?? process.env,
    proc: deps.proc ?? defaultProcessApi,
    fetch: deps.fetch ?? fetch,
    state: adapterState,
    force: !!opts.force,
  };
  let obs: Observation;
  try {
    obs = await withTimeout(adapter.collect(ctx), COLLECT_TIMEOUT_MS, () => ({
      status: 'error',
      error: { code: 'timeout', message: `collection exceeded ${COLLECT_TIMEOUT_MS / 1000}s` },
      pools: [],
    }));
  } catch (err) {
    obs = { status: 'error', error: { code: 'unknown', message: safeErrorMessage(err) }, pools: [] };
  }
  const t = now();
  let result!: AccountState;
  const queued: OutboxEntry[] = [];
  updateStore(deps.paths, (s) => {
    const st = s.accounts[account.id] ?? newAccountState(account.id, provider, service, account.label);
    st.provider = provider;
    st.service = service;
    st.label = account.label;
    st.adapterState = adapterState;
    st.checkedAt = t.toISOString();
    st.status = obs.status;
    st.error = obs.error ?? null;
    st.notes = obs.notes ?? [];
    if (obs.identity) {
      for (const [k, v] of Object.entries(obs.identity)) if (v) (st.identity as Record<string, unknown>)[k] = v;
    }
    if (account.plan) st.identity.plan = account.plan;
    if (obs.status === 'ok') {
      st.failures = 0;
      st.lastSuccessAt = st.checkedAt;
    } else if (obs.status === 'error') st.failures += 1;
    for (const snap of mergePools(st, obs.pools, t, deps.config.heartbeatSeconds)) queued.push({ accountId: account.id, snapshot: snap });
    st.nextRunAt = new Date(t.getTime() + nextRunDelaySeconds(account, st) * 1000).toISOString();
    s.accounts[account.id] = st;
    result = st;
  });
  appendOutbox(deps.paths, queued);
  log.info('collected', { status: obs.status, pools: obs.pools.length, queued: queued.length, error: obs.error?.code });
  return result;
}

export async function collectAll(deps: CollectDeps, opts: { force?: boolean; only?: string[]; dueOnly?: boolean } = {}): Promise<AccountState[]> {
  const now = (deps.now ?? (() => new Date()))();
  const out: AccountState[] = [];
  let states: Record<string, AccountState> = {};
  updateStore(deps.paths, (s) => {
    states = s.accounts;
  });
  for (const account of deps.config.accounts) {
    if (!account.enabled) continue;
    if (opts.only?.length && !opts.only.includes(account.id)) continue;
    const st = states[account.id];
    if (opts.dueOnly && st?.nextRunAt && new Date(st.nextRunAt).getTime() > now.getTime()) continue;
    out.push(await collectAccount(account, deps, { force: opts.force }));
  }
  return out;
}
