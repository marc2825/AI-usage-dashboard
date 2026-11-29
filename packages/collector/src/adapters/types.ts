import type {
  AccountStatus,
  CollectError,
  Confidence,
  ErrorCode,
  PoolSnapshot,
  PoolStatus,
  ProviderId,
  QuotaUnit,
  Source,
  WindowKind,
} from '@aiusage/core';
import { safeErrorMessage } from '@aiusage/core';
import type { AccountConfig } from '../config.js';
import type { Logger } from '../log.js';
import type { Paths } from '../paths.js';
import type { ResolvedCommand, RunOptions, RunResult } from '../process.js';
import type { ChildProcess } from 'node:child_process';

/** A pool observation produced by an adapter (snapshotId is assigned by the store). */
export type PoolObservation = Omit<PoolSnapshot, 'snapshotId'>;

export interface Identity {
  /** Stable provider-side identifier (account UUID, account id, email). Never a secret. */
  stableId?: string | null;
  email?: string | null;
  plan?: string | null;
  workspace?: string | null;
}

export interface Observation {
  status: AccountStatus;
  error?: CollectError | null;
  identity?: Identity;
  pools: PoolObservation[];
  /** Non-fatal notes for `doctor` / CLI output. */
  notes?: string[];
}

/** Process helpers are injectable so adapters can be tested without real binaries. */
export interface ProcessApi {
  resolve(name: string, args: string[]): ResolvedCommand | null;
  run(cmd: ResolvedCommand, opts: RunOptions): Promise<RunResult>;
  spawn(cmd: ResolvedCommand, opts: { env?: NodeJS.ProcessEnv; cwd?: string }): ChildProcess;
}

export interface AdapterContext {
  account: AccountConfig;
  paths: Paths;
  now: () => Date;
  log: Logger;
  env: NodeJS.ProcessEnv;
  proc: ProcessApi;
  fetch: typeof fetch;
  /** Small persisted per-account state for the adapter (e.g. last probe time). */
  state: Record<string, unknown>;
  /** True when the user explicitly asked for a refresh (bypass soft intervals). */
  force: boolean;
}

export interface DoctorCheck {
  ok: boolean;
  label: string;
  detail?: string;
}

export interface Adapter {
  id: string;
  /** Provider for accounts using this adapter (null = taken from account config). */
  provider: ProviderId | null;
  service: string | null;
  title: string;
  /** Default and minimum polling interval. */
  defaultIntervalSeconds: number;
  minIntervalSeconds: number;
  method: Source['method'];
  confidence: Confidence;
  collect(ctx: AdapterContext): Promise<Observation>;
  doctor?(ctx: AdapterContext): Promise<DoctorCheck[]>;
}

export interface PoolInit {
  key: string;
  label: string;
  unit?: QuotaUnit;
  windowKind?: WindowKind;
  windowSeconds?: number | null;
  models?: string[];
  sharedWith?: string[];
  parentKey?: string | null;
  used?: number | null;
  limit?: number | null;
  remaining?: number | null;
  usedPercent?: number | null;
  status?: PoolStatus;
  resetsAt?: string | null;
  resetText?: string | null;
  observedAt: string;
  source: Source;
  confidence: Confidence;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);

/** Build a pool observation, normalising numbers and deriving status. */
export function makePool(p: PoolInit): PoolObservation {
  const used = num(p.used);
  const limit = num(p.limit);
  const remaining = num(p.remaining);
  const usedPercent = num(p.usedPercent);
  const hasValue = used !== null || remaining !== null || usedPercent !== null;
  return {
    key: p.key,
    label: p.label.slice(0, 120),
    unit: p.unit ?? 'percent',
    windowKind: p.windowKind ?? 'unknown',
    ...(p.windowSeconds ? { windowSeconds: Math.round(p.windowSeconds) } : {}),
    ...(p.models?.length ? { models: p.models } : {}),
    ...(p.sharedWith?.length ? { sharedWith: p.sharedWith } : {}),
    ...(p.parentKey ? { parentKey: p.parentKey } : {}),
    used,
    limit,
    remaining,
    usedPercent: usedPercent === null ? null : Math.min(10_000, usedPercent),
    status: p.status ?? (hasValue ? 'ok' : 'unknown'),
    resetsAt: p.resetsAt ?? null,
    resetText: p.resetText ?? null,
    observedAt: p.observedAt,
    source: p.source,
    confidence: p.confidence,
  };
}

export function errorObservation(code: ErrorCode, err: unknown, status?: AccountStatus): Observation {
  const map: Partial<Record<ErrorCode, AccountStatus>> = {
    auth_required: 'auth_required',
    not_installed: 'not_installed',
    unsupported: 'unsupported',
  };
  return {
    status: status ?? map[code] ?? 'error',
    error: { code, message: safeErrorMessage(err) },
    pools: [],
  };
}

/** Convert unix seconds (or ms) to ISO. */
export function epochToIso(v: unknown): string | null {
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) return null;
  const ms = v > 1e12 ? v : v * 1000;
  const d = new Date(ms);
  return Number.isFinite(d.getTime()) ? d.toISOString() : null;
}

export function toIso(v: unknown): string | null {
  if (typeof v === 'number') return epochToIso(v);
  if (typeof v !== 'string' || !v) return null;
  const d = new Date(v);
  return Number.isFinite(d.getTime()) ? d.toISOString() : null;
}

export function slug(s: string): string {
  return (
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 60) || 'pool'
  );
}

export function humanize(key: string): string {
  const s = key.replace(/[_\-.]+/g, ' ').trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
}
