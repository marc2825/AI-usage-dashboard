/**
 * Codex adapter (OpenAI) — official `codex app-server` JSON-RPC.
 *
 *   codex -s read-only -a never app-server
 *   -> initialize {clientInfo}
 *   -> initialized (notification)
 *   -> account/read {refreshToken:false}
 *   -> account/rateLimits/read {excludeResetCreditDetails:true}
 *
 * Authentication is entirely handled by Codex itself; this adapter never opens
 * auth.json or the OS keyring. CODEX_HOME selects the account profile.
 *
 * Optional fallback (opt-in, `sessionLogFallback: true`): parse the latest
 * `token_count` event in $CODEX_HOME/sessions/**\/rollout-*.jsonl. Only that line is
 * parsed; conversation lines are skipped and never stored.
 */
import { closeSync, existsSync, openSync, readdirSync, readSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { windowKindFromSeconds, windowLabelFromSeconds, type Source } from '@aiusage/core';
import { RpcClosedError, RpcError, RpcTimeoutError, StdioRpcClient } from '../jsonrpc.js';
import { expandHome, VERSION } from '../paths.js';
import {
  epochToIso,
  errorObservation,
  makePool,
  type Adapter,
  type AdapterContext,
  type DoctorCheck,
  type Observation,
  type PoolObservation,
} from './types.js';

export interface CodexOptions {
  codexHome?: string;
  codexPath?: string;
  sessionLogFallback?: boolean;
  timeoutSeconds?: number;
}

const SHARED = ['codex-cli', 'codex-app', 'codex-ide', 'codex-cloud'];

interface RateWindow {
  usedPercent?: number;
  windowDurationMins?: number | null;
  resetsAt?: number | null;
}
interface RateSnapshot {
  limitId?: string | null;
  limitName?: string | null;
  primary?: RateWindow | null;
  secondary?: RateWindow | null;
  credits?: { hasCredits?: boolean; unlimited?: boolean; balance?: string | null } | null;
  individualLimit?: { limit?: string; used?: string; remainingPercent?: number; resetsAt?: number } | null;
  planType?: string | null;
}
export interface RateLimitsResponse {
  rateLimits?: RateSnapshot;
  rateLimitsByLimitId?: Record<string, RateSnapshot> | null;
  accountId?: string | null;
}
export interface AccountResponse {
  account?: { type?: string; email?: string | null; planType?: string | null; workspaceName?: string | null } | null;
  requiresOpenaiAuth?: boolean;
  userId?: string | null;
}

function opts(ctx: AdapterContext): CodexOptions {
  return ctx.account.options as CodexOptions;
}

export function codexHomeOf(ctx: AdapterContext): string {
  const o = opts(ctx);
  return expandHome(o.codexHome ?? ctx.env.CODEX_HOME ?? join(homedir(), '.codex'));
}

function windowPool(
  limitId: string,
  limitName: string | null | undefined,
  slot: 'primary' | 'secondary',
  w: RateWindow | null | undefined,
  observedAt: string,
  source: Source,
): PoolObservation | null {
  if (!w || typeof w.usedPercent !== 'number') return null;
  const secs = typeof w.windowDurationMins === 'number' ? w.windowDurationMins * 60 : null;
  const wl = windowLabelFromSeconds(secs) ?? (slot === 'primary' ? 'Short-term' : 'Long-term');
  const base = limitId === 'codex' ? '' : `${limitName || limitId} `;
  return makePool({
    key: `${limitId}.${slot}`,
    label: `${base}${wl}`.trim(),
    unit: 'percent',
    windowKind: windowKindFromSeconds(secs),
    windowSeconds: secs,
    // Limits other than the main "codex" one apply to specific models only.
    ...(limitId === 'codex' ? {} : { models: [limitName || limitId] }),
    sharedWith: SHARED,
    usedPercent: w.usedPercent,
    resetsAt: epochToIso(w.resetsAt),
    observedAt,
    source,
    confidence: source.method === 'local_log' ? 'official_unstable' : 'official',
  });
}

/** Map an app-server rate limit response to pools. Exported for tests. */
export function mapRateLimits(res: RateLimitsResponse, observedAt: string, source: Source): PoolObservation[] {
  const snapshots: Array<[string, RateSnapshot]> = [];
  if (res.rateLimitsByLimitId && Object.keys(res.rateLimitsByLimitId).length) {
    for (const [id, s] of Object.entries(res.rateLimitsByLimitId)) snapshots.push([s.limitId || id, s]);
  } else if (res.rateLimits) {
    snapshots.push([res.rateLimits.limitId || 'codex', res.rateLimits]);
  }
  const pools: PoolObservation[] = [];
  let creditsDone = false;
  for (const [rawId, s] of snapshots) {
    const id = rawId.replace(/[^a-z0-9._:-]/gi, '_').toLowerCase() || 'codex';
    for (const slot of ['primary', 'secondary'] as const) {
      const p = windowPool(id, s.limitName, slot, s[slot], observedAt, source);
      if (p) pools.push(p);
    }
    const il = s.individualLimit;
    if (il && (il.limit !== undefined || il.remainingPercent !== undefined)) {
      const limit = Number(il.limit);
      const used = Number(il.used);
      pools.push(
        makePool({
          key: `${id}.spend_control`,
          label: `${id === 'codex' ? '' : `${s.limitName || id} `}Spend control`.trim(),
          unit: 'unknown',
          windowKind: 'billing_period',
          limit: Number.isFinite(limit) ? limit : null,
          used: Number.isFinite(used) ? used : null,
          usedPercent: typeof il.remainingPercent === 'number' ? 100 - il.remainingPercent : null,
          resetsAt: epochToIso(il.resetsAt),
          observedAt,
          source,
          confidence: 'official',
        }),
      );
    }
    const c = s.credits;
    if (c && !creditsDone && (c.hasCredits || c.unlimited || c.balance != null)) {
      creditsDone = true;
      const bal = c.balance != null ? Number(c.balance) : null;
      pools.push(
        makePool({
          key: 'codex.credits',
          label: 'Credits',
          unit: 'credits',
          windowKind: 'none',
          remaining: bal !== null && Number.isFinite(bal) ? bal : null,
          status: c.unlimited ? 'unlimited' : bal !== null && Number.isFinite(bal) ? 'ok' : 'unknown',
          sharedWith: SHARED,
          observedAt,
          source,
          confidence: 'official',
        }),
      );
    }
  }
  return pools;
}

function planOf(res: RateLimitsResponse | null, acc: AccountResponse | null): string | null {
  const fromRate = res?.rateLimits?.planType ?? Object.values(res?.rateLimitsByLimitId ?? {})[0]?.planType;
  return (fromRate && fromRate !== 'unknown' ? fromRate : null) ?? acc?.account?.planType ?? null;
}

async function viaAppServer(ctx: AdapterContext): Promise<Observation> {
  const o = opts(ctx);
  const timeout = Math.min(Math.max((o.timeoutSeconds ?? 30) * 1000, 5000), 120_000);
  const cmd = ctx.proc.resolve(o.codexPath ?? 'codex', ['-s', 'read-only', '-a', 'never', 'app-server']);
  if (!cmd) return errorObservation('not_installed', 'codex CLI not found on PATH (set options.codexPath)');
  const home = codexHomeOf(ctx);
  if (!existsSync(home)) {
    return errorObservation('auth_required', `CODEX_HOME "${home}" does not exist. Sign in with: CODEX_HOME="${home}" codex login`);
  }
  const env = { ...ctx.env, CODEX_HOME: home, NO_COLOR: '1' };
  const child = ctx.proc.spawn(cmd, { env, cwd: tmpdir() });
  const rpc = new StdioRpcClient(child);
  try {
    return await talkToAppServer(ctx, rpc, timeout);
  } catch (err) {
    if (err instanceof RpcClosedError) {
      // Surface the CLI's own error line (e.g. config errors), redacted by the caller.
      const line = rpc.stderrTail.split('\n').find((l) => /^error[:\s]/i.test(l.trim()));
      throw new RpcClosedError(line ? line.trim().slice(0, 200) : err.detail);
    }
    throw err;
  } finally {
    rpc.close();
  }
}

async function talkToAppServer(ctx: AdapterContext, rpc: StdioRpcClient, timeout: number): Promise<Observation> {
  {
    const init = await rpc.request<{ userAgent?: string }>('initialize', { clientInfo: { name: 'aiusage', title: 'AI Usage Dashboard', version: VERSION } }, timeout);
    rpc.notify('initialized');
    const clientVersion = /\/(\d+\.\d+\.\d+)/.exec(init?.userAgent ?? '')?.[1];
    const source: Source = { adapter: 'codex', method: 'official_cli', detail: 'app-server', ...(clientVersion ? { clientVersion } : {}) };
    const acc = await rpc.request<AccountResponse>('account/read', { refreshToken: false }, timeout);
    if (!acc?.account) {
      return { ...errorObservation('auth_required', 'Codex is not signed in for this CODEX_HOME. Run `codex login`.'), identity: {} };
    }
    if (acc.account.type && acc.account.type !== 'chatgpt') {
      return errorObservation('unsupported', `Codex is using "${acc.account.type}" auth; plan usage limits are only available for ChatGPT sign-in.`);
    }
    let res: RateLimitsResponse;
    try {
      res = await rpc.request<RateLimitsResponse>('account/rateLimits/read', { excludeResetCreditDetails: true }, timeout);
    } catch (err) {
      if (err instanceof RpcError && /auth/i.test(err.message)) return errorObservation('auth_required', err.message);
      throw err;
    }
    const observedAt = ctx.now().toISOString();
    const pools = mapRateLimits(res, observedAt, source);
    return {
      status: pools.length ? 'ok' : 'no_data',
      identity: {
        stableId: res.accountId ?? acc.userId ?? acc.account.email ?? null,
        email: acc.account.email ?? null,
        plan: planOf(res, acc),
        workspace: acc.account.workspaceName ?? null,
      },
      pools,
      ...(pools.length ? {} : { error: { code: 'unknown', message: 'app-server returned no rate limit windows' } }),
    };
  }
}

/** Find the newest rollout file without walking the whole tree. */
export function newestRolloutFile(sessionsDir: string): string | null {
  const sortedDirs = (dir: string) => {
    try {
      return readdirSync(dir, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name)
        .sort()
        .reverse();
    } catch {
      return [];
    }
  };
  for (const y of sortedDirs(sessionsDir).slice(0, 3)) {
    for (const m of sortedDirs(join(sessionsDir, y))) {
      for (const d of sortedDirs(join(sessionsDir, y, m))) {
        const dir = join(sessionsDir, y, m, d);
        let files: string[] = [];
        try {
          files = readdirSync(dir).filter((f) => f.startsWith('rollout-') && f.endsWith('.jsonl'));
        } catch {
          continue;
        }
        if (!files.length) continue;
        files.sort((a, b) => statSync(join(dir, b)).mtimeMs - statSync(join(dir, a)).mtimeMs);
        return join(dir, files[0]!);
      }
    }
  }
  return null;
}

function readTail(file: string, bytes: number): string {
  const fd = openSync(file, 'r');
  try {
    const size = statSync(file).size;
    const start = Math.max(0, size - bytes);
    const buf = Buffer.alloc(size - start);
    readSync(fd, buf, 0, buf.length, start);
    return buf.toString('utf8');
  } finally {
    closeSync(fd);
  }
}

/** Parse the latest rate_limits from rollout JSONL text. Exported for tests. */
export function parseRolloutRateLimits(text: string): { observedAt: string; res: RateLimitsResponse } | null {
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (!line.includes('"token_count"') || !line.includes('rate_limits')) continue;
    let obj: any;
    try {
      obj = JSON.parse(line);
    } catch {
      continue;
    }
    const rl = obj?.payload?.rate_limits ?? obj?.payload?.info?.rate_limits ?? obj?.msg?.rate_limits;
    if (!rl || typeof rl !== 'object') continue;
    const ts: string | undefined = obj.timestamp;
    const observedAt = ts && Number.isFinite(new Date(ts).getTime()) ? new Date(ts).toISOString() : null;
    if (!observedAt) continue;
    const win = (w: any): RateWindow | null => {
      if (!w || typeof w.used_percent !== 'number') return null;
      let resetsAt: number | null = typeof w.resets_at === 'number' ? w.resets_at : null;
      if (resetsAt === null && typeof w.resets_in_seconds === 'number') resetsAt = new Date(observedAt).getTime() / 1000 + w.resets_in_seconds;
      return { usedPercent: w.used_percent, windowDurationMins: w.window_minutes ?? null, resetsAt };
    };
    const snap: RateSnapshot = {
      limitId: rl.limit_id ?? 'codex',
      limitName: rl.limit_name ?? null,
      primary: win(rl.primary),
      secondary: win(rl.secondary),
      credits: rl.credits ? { hasCredits: rl.credits.has_credits, unlimited: rl.credits.unlimited, balance: rl.credits.balance ?? null } : null,
      planType: rl.plan_type ?? null,
    };
    return { observedAt, res: { rateLimits: snap } };
  }
  return null;
}

function viaSessionLog(ctx: AdapterContext): Observation | null {
  const file = newestRolloutFile(join(codexHomeOf(ctx), 'sessions'));
  if (!file) return null;
  const parsed = parseRolloutRateLimits(readTail(file, 512 * 1024));
  if (!parsed) return null;
  const source: Source = { adapter: 'codex', method: 'local_log', detail: 'session-log' };
  const pools = mapRateLimits(parsed.res, parsed.observedAt, source);
  return {
    status: pools.length ? 'ok' : 'no_data',
    identity: { plan: parsed.res.rateLimits?.planType ?? null },
    pools,
    notes: ['Values come from the last Codex session log and may be old.'],
  };
}

export const codexAdapter: Adapter = {
  id: 'codex',
  provider: 'openai',
  service: 'codex',
  title: 'Codex (app-server)',
  defaultIntervalSeconds: 600,
  minIntervalSeconds: 120,
  method: 'official_cli',
  confidence: 'official',
  async collect(ctx) {
    const o = opts(ctx);
    let primary: Observation;
    try {
      primary = await viaAppServer(ctx);
    } catch (err) {
      const code = err instanceof RpcTimeoutError ? 'timeout' : err instanceof RpcClosedError ? 'process_failed' : 'unknown';
      primary = errorObservation(code, err);
    }
    if (primary.status === 'ok' || primary.status === 'auth_required' || !o.sessionLogFallback) return primary;
    try {
      const fb = viaSessionLog(ctx);
      if (fb && fb.pools.length) {
        return { ...fb, notes: [...(fb.notes ?? []), `app-server failed: ${primary.error?.message ?? primary.status}`] };
      }
    } catch (err) {
      ctx.log.debug('session log fallback failed', { err: String(err) });
    }
    return primary;
  },
  async doctor(ctx) {
    const checks: DoctorCheck[] = [];
    const o = opts(ctx);
    const cmd = ctx.proc.resolve(o.codexPath ?? 'codex', ['--version']);
    checks.push({ ok: !!cmd, label: 'codex CLI found', detail: cmd?.path ?? 'not on PATH' });
    if (cmd) {
      const r = await ctx.proc.run(cmd, { timeoutMs: 15000, env: { ...ctx.env, CODEX_HOME: codexHomeOf(ctx) } });
      checks.push({ ok: r.code === 0, label: 'codex --version', detail: r.stdout.trim().split('\n')[0] ?? r.stderr.slice(0, 120) });
    }
    checks.push({ ok: true, label: 'CODEX_HOME', detail: codexHomeOf(ctx) });
    return checks;
  },
};
