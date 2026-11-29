/**
 * Status-line bridges.
 *
 * Claude Code and the Antigravity CLI pipe a JSON document to a user-configured
 * status-line command. `aiusage claude statusline` / `aiusage antigravity statusline`
 * act as that command: they extract ONLY the usage-related fields, store them in a
 * small "drop" file for the collector, and print a status line (or the output of the
 * user's previous status-line command, which they wrap).
 *
 * Never stored: cwd, transcript paths, workspace, session names, prompts.
 * The bridge must be fast and must never fail the host CLI: all errors are swallowed.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readJsonFile, writeJsonFile } from './fsutil.js';
import { normalizePath, type Paths } from './paths.js';

export interface ClaudeRateWindow {
  used_percentage?: number | null;
  resets_at?: number | null;
  used_usd?: number | null;
  limit_usd?: number | null;
  period?: string | null;
}

export interface ClaudeDrop {
  kind: 'claude';
  version: string | null;
  lastSeenAt: string;
  /** When the stored rate limits were last refreshed by an API response. */
  rateLimitsAt: string | null;
  rateLimits: Record<string, ClaudeRateWindow> | null;
  sig: string | null;
}

export interface AntigravityQuota {
  remaining_fraction?: number | null;
  reset_time?: string | null;
  reset_in_seconds?: number | null;
}

export interface AntigravityDrop {
  kind: 'antigravity';
  version: string | null;
  lastSeenAt: string;
  quotaAt: string | null;
  quota: Record<string, AntigravityQuota> | null;
  planTier: string | null;
  email: string | null;
  sig: string | null;
}

export function claudeConfigDirOf(explicit: string | undefined, env: NodeJS.ProcessEnv): string {
  return explicit ?? env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude');
}

export function dropKeyFor(dir: string): string {
  return createHash('sha256').update(normalizePath(dir)).digest('hex').slice(0, 16);
}

export function claudeDropPath(paths: Paths, configDir: string): string {
  return join(paths.bridgeDir, 'claude', `${dropKeyFor(configDir)}.json`);
}

export function antigravityDropPath(paths: Paths, profile = 'default'): string {
  return join(paths.bridgeDir, 'antigravity', `${profile.replace(/[^a-z0-9_-]/gi, '_')}.json`);
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Keep only known numeric/string fields of rate limit windows. */
function sanitizeRateLimits(rl: unknown): Record<string, ClaudeRateWindow> | null {
  if (!rl || typeof rl !== 'object') return null;
  const out: Record<string, ClaudeRateWindow> = {};
  for (const [k, v] of Object.entries(rl as Record<string, unknown>)) {
    if (!/^[a-z0-9_]{1,40}$/i.test(k) || !v || typeof v !== 'object') continue;
    const w = v as Record<string, unknown>;
    out[k] = {
      used_percentage: num(w.used_percentage),
      resets_at: num(w.resets_at),
      ...(num(w.used_usd) !== null ? { used_usd: num(w.used_usd) } : {}),
      ...(num(w.limit_usd) !== null ? { limit_usd: num(w.limit_usd) } : {}),
      ...(typeof w.period === 'string' ? { period: w.period.slice(0, 20) } : {}),
    };
  }
  return Object.keys(out).length ? out : null;
}

/** Update the Claude drop from a status-line payload. Returns the new drop. */
export function updateClaudeDrop(paths: Paths, configDir: string, payload: any, now: Date): ClaudeDrop {
  const file = claudeDropPath(paths, configDir);
  const prev = readJsonFile<ClaudeDrop>(file);
  const rl = sanitizeRateLimits(payload?.rate_limits);
  // A new API response changes these counters; only then are the limits "fresh".
  const sig = [
    typeof payload?.session_id === 'string' ? createHash('sha256').update(payload.session_id).digest('hex').slice(0, 12) : '',
    num(payload?.cost?.total_api_duration_ms) ?? '',
    num(payload?.context_window?.total_output_tokens) ?? '',
  ].join(':');
  const changed = rl && (JSON.stringify(rl) !== JSON.stringify(prev?.rateLimits) || sig !== prev?.sig);
  const drop: ClaudeDrop = {
    kind: 'claude',
    version: typeof payload?.version === 'string' ? payload.version.slice(0, 40) : prev?.version ?? null,
    lastSeenAt: now.toISOString(),
    rateLimits: rl ?? prev?.rateLimits ?? null,
    rateLimitsAt: changed ? now.toISOString() : prev?.rateLimitsAt ?? null,
    sig: rl ? sig : prev?.sig ?? null,
  };
  writeJsonFile(file, drop);
  return drop;
}

function sanitizeQuota(q: unknown): Record<string, AntigravityQuota> | null {
  if (!q || typeof q !== 'object') return null;
  const out: Record<string, AntigravityQuota> = {};
  for (const [k, v] of Object.entries(q as Record<string, unknown>)) {
    if (!/^[a-z0-9_.:-]{1,80}$/i.test(k) || !v || typeof v !== 'object') continue;
    const w = v as Record<string, unknown>;
    out[k] = {
      remaining_fraction: num(w.remaining_fraction),
      reset_time: typeof w.reset_time === 'string' ? w.reset_time.slice(0, 40) : null,
      reset_in_seconds: num(w.reset_in_seconds),
    };
  }
  return Object.keys(out).length ? out : null;
}

export function updateAntigravityDrop(paths: Paths, profile: string, payload: any, now: Date): AntigravityDrop {
  const file = antigravityDropPath(paths, profile);
  const prev = readJsonFile<AntigravityDrop>(file);
  const quota = sanitizeQuota(payload?.quota);
  const sig = [
    typeof payload?.session_id === 'string' ? createHash('sha256').update(payload.session_id).digest('hex').slice(0, 12) : '',
    num(payload?.context_window?.total_input_tokens) ?? '',
    num(payload?.context_window?.total_output_tokens) ?? '',
  ].join(':');
  const changed = quota && (JSON.stringify(quota) !== JSON.stringify(prev?.quota) || sig !== prev?.sig);
  const drop: AntigravityDrop = {
    kind: 'antigravity',
    version: typeof payload?.version === 'string' ? payload.version.slice(0, 40) : prev?.version ?? null,
    lastSeenAt: now.toISOString(),
    quota: quota ?? prev?.quota ?? null,
    quotaAt: changed ? now.toISOString() : prev?.quotaAt ?? null,
    planTier: typeof payload?.plan_tier === 'string' ? payload.plan_tier.slice(0, 60) : prev?.planTier ?? null,
    email: typeof payload?.email === 'string' && payload.email.includes('@') ? payload.email.slice(0, 254) : prev?.email ?? null,
    sig: quota ? sig : prev?.sig ?? null,
  };
  writeJsonFile(file, drop);
  return drop;
}

export function defaultClaudeLine(drop: ClaudeDrop | null): string {
  const rl = drop?.rateLimits;
  if (!rl) return '';
  const parts: string[] = [];
  const fmt = (label: string, w?: ClaudeRateWindow) => {
    if (w && typeof w.used_percentage === 'number') parts.push(`${label} ${Math.round(w.used_percentage)}%`);
  };
  fmt('5h', rl.five_hour);
  fmt('7d', rl.seven_day);
  return parts.join(' · ');
}

export function defaultAntigravityLine(drop: AntigravityDrop | null): string {
  if (!drop?.quota) return '';
  const vals = Object.values(drop.quota)
    .map((q) => q.remaining_fraction)
    .filter((v): v is number => typeof v === 'number');
  if (!vals.length) return '';
  return `quota ${Math.round(Math.min(...vals) * 100)}% left`;
}

/** Run the user's previous status-line command with the same stdin and return its stdout. */
export function runWrapped(command: string, stdin: string, env: NodeJS.ProcessEnv, timeoutMs = 4000): Promise<string> {
  return new Promise((resolve) => {
    let out = '';
    let done = false;
    const finish = () => {
      if (!done) {
        done = true;
        resolve(out);
      }
    };
    try {
      const sh = env.SHELL && process.platform !== 'win32' ? env.SHELL : undefined;
      const child = sh
        ? spawn(sh, ['-c', command], { env, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true })
        : spawn(command, { env, shell: true, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
      const t = setTimeout(() => {
        child.kill();
        finish();
      }, timeoutMs);
      child.stdout?.on('data', (d: Buffer) => {
        if (out.length < 16_384) out += d.toString('utf8');
      });
      child.on('error', finish);
      child.on('close', () => {
        clearTimeout(t);
        finish();
      });
      child.stdin?.on('error', () => {});
      child.stdin?.end(stdin);
    } catch {
      finish();
    }
  });
}

export function readStdin(maxBytes = 2 * 1024 * 1024, timeoutMs = 3000): Promise<string> {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) return resolve('');
    let data = '';
    const t = setTimeout(() => resolve(data), timeoutMs);
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (c: string) => {
      if (data.length < maxBytes) data += c;
    });
    process.stdin.on('end', () => {
      clearTimeout(t);
      resolve(data);
    });
    process.stdin.on('error', () => {
      clearTimeout(t);
      resolve(data);
    });
  });
}

export function encodeWrap(cmd: string): string {
  return Buffer.from(cmd, 'utf8').toString('base64url');
}

export function decodeWrap(b64: string): string {
  return Buffer.from(b64, 'base64url').toString('utf8');
}
