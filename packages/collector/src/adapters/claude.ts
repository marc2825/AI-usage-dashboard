/**
 * Claude adapter (Anthropic) — Claude Code / claude.ai share the same plan limits.
 *
 * Sources (no credentials are ever read):
 *  1. statusline (default): Claude Code's official status-line JSON `rate_limits`
 *     (five_hour, seven_day, spend_limit), captured by `aiusage claude statusline`.
 *  2. usage probe (opt-in `cliProbe: true`): runs the unmodified `claude /usage`
 *     non-interactively and parses the text (adds model-scoped weekly limits such as
 *     Sonnet/Fable and usage credits).
 *
 * Identity: `<config>/.claude.json` (default `~/.claude.json`) `oauthAccount` fields
 * (accountUuid, emailAddress). That file holds no OAuth tokens; only these fields
 * are read. OAuth tokens live in `.credentials.json` / Keychain, which are never opened.
 */
import { mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Source } from '@aiusage/core';
import { claudeConfigDirOf, claudeDropPath, type ClaudeDrop, type ClaudeRateWindow } from '../bridge.js';
import { readJsonFile } from '../fsutil.js';
import { expandHome, normalizePath } from '../paths.js';
import { parseClaudeUsageText } from './claude-usage-text.js';
import {
  epochToIso,
  errorObservation,
  humanize,
  makePool,
  type Adapter,
  type AdapterContext,
  type DoctorCheck,
  type Identity,
  type Observation,
  type PoolObservation,
} from './types.js';

export interface ClaudeOptions {
  configDir?: string;
  cliProbe?: boolean;
  probeIntervalSeconds?: number;
  claudePath?: string;
}

const SHARED = ['claude.ai', 'claude-code', 'claude-desktop'];

function opts(ctx: AdapterContext): ClaudeOptions {
  return ctx.account.options as ClaudeOptions;
}

export function configDirOf(ctx: AdapterContext): string {
  const o = opts(ctx);
  return expandHome(claudeConfigDirOf(o.configDir, ctx.env));
}

/** Read only identity fields from .claude.json. */
export function readClaudeIdentity(configDir: string, env: NodeJS.ProcessEnv): Identity {
  const candidates = [join(configDir, '.claude.json')];
  const isDefault = normalizePath(configDir) === normalizePath(join(homedir(), '.claude')) && !env.CLAUDE_CONFIG_DIR;
  if (isDefault) candidates.push(join(homedir(), '.claude.json'));
  for (const file of candidates) {
    try {
      const j = JSON.parse(readFileSync(file, 'utf8')) as { oauthAccount?: Record<string, unknown> };
      const oa = j.oauthAccount;
      if (oa && typeof oa === 'object') {
        const email = typeof oa.emailAddress === 'string' ? oa.emailAddress : null;
        const uuid = typeof oa.accountUuid === 'string' ? oa.accountUuid : null;
        return { stableId: uuid ?? email, email, workspace: typeof oa.organizationName === 'string' ? oa.organizationName : null };
      }
    } catch {
      /* missing or unreadable */
    }
  }
  return {};
}

const KNOWN: Record<string, { key: string; label: string; windowKind: 'rolling' | 'weekly'; windowSeconds?: number }> = {
  five_hour: { key: 'session', label: 'Session (5h)', windowKind: 'rolling', windowSeconds: 5 * 3600 },
  seven_day: { key: 'weekly_all', label: 'Weekly (all models)', windowKind: 'weekly', windowSeconds: 7 * 86400 },
};

/** Map status-line rate_limits to pools. Exported for tests. */
export function mapStatuslineRateLimits(rl: Record<string, ClaudeRateWindow>, observedAt: string, version: string | null): PoolObservation[] {
  const source: Source = { adapter: 'claude', method: 'official_output', detail: 'statusline', ...(version ? { clientVersion: version } : {}) };
  const pools: PoolObservation[] = [];
  for (const [name, w] of Object.entries(rl)) {
    if (!w || typeof w.used_percentage !== 'number') continue;
    const known = KNOWN[name];
    if (known) {
      pools.push(
        makePool({
          ...known,
          unit: 'percent',
          sharedWith: SHARED,
          usedPercent: w.used_percentage,
          resetsAt: epochToIso(w.resets_at),
          observedAt,
          source,
          confidence: 'official',
        }),
      );
    } else if (name === 'spend_limit') {
      const period = w.period === 'daily' || w.period === 'weekly' || w.period === 'monthly' ? w.period : 'unknown';
      const hasUsd = typeof w.limit_usd === 'number';
      pools.push(
        makePool({
          key: 'spend_limit',
          label: 'Spend limit',
          unit: hasUsd ? 'usd' : 'percent',
          windowKind: period,
          used: hasUsd ? w.used_usd ?? null : null,
          limit: hasUsd ? w.limit_usd ?? null : null,
          usedPercent: w.used_percentage,
          resetsAt: epochToIso(w.resets_at),
          observedAt,
          source,
          confidence: 'official',
        }),
      );
    } else {
      pools.push(
        makePool({
          key: `rl_${name}`.toLowerCase(),
          label: humanize(name),
          unit: 'percent',
          usedPercent: w.used_percentage,
          resetsAt: epochToIso(w.resets_at),
          observedAt,
          source,
          confidence: 'official',
        }),
      );
    }
  }
  return pools;
}

/** Map parsed `/usage` text to pools. Exported for tests. */
export function mapUsageText(text: string, now: Date, version?: string): { pools: PoolObservation[]; identity: Identity } {
  const parsed = parseClaudeUsageText(text, now);
  const observedAt = now.toISOString();
  const source: Source = { adapter: 'claude', method: 'official_cli', detail: 'usage-probe', ...(version ? { clientVersion: version } : {}) };
  const pools = parsed.sections.map((s) =>
    makePool({
      key: s.key,
      label: s.label,
      unit: 'percent',
      windowKind: s.kind === 'session' ? 'rolling' : 'weekly',
      windowSeconds: s.kind === 'session' ? 5 * 3600 : 7 * 86400,
      ...(s.model ? { models: [s.model], parentKey: 'weekly_all' } : {}),
      sharedWith: SHARED,
      usedPercent: s.usedPercent,
      resetsAt: s.resetsAt,
      resetText: s.resetsAt ? null : s.resetText,
      observedAt,
      source,
      confidence: 'official_unstable',
    }),
  );
  if (parsed.credits) {
    pools.push(
      makePool({
        key: 'usage_credits',
        label: 'Usage credits',
        unit: 'usd',
        windowKind: 'monthly',
        used: parsed.credits.used,
        limit: parsed.credits.limit,
        observedAt,
        source,
        confidence: 'official_unstable',
      }),
    );
  }
  return { pools, identity: { email: parsed.email, workspace: parsed.org, plan: parsed.plan } };
}

async function runProbe(ctx: AdapterContext): Promise<{ pools: PoolObservation[]; identity: Identity } | { error: Observation }> {
  const o = opts(ctx);
  const settings = JSON.stringify({ disableAllHooks: true, remoteControlAtStartup: false });
  const cmd = ctx.proc.resolve(o.claudePath ?? 'claude', ['--strict-mcp-config', '--settings', settings, '/usage']);
  if (!cmd) return { error: errorObservation('not_installed', 'claude CLI not found on PATH (set options.claudePath)') };
  const cwd = join(ctx.paths.stateDir, 'claude-probe');
  mkdirSync(cwd, { recursive: true });
  const env = { ...ctx.env, CLAUDE_CONFIG_DIR: configDirOf(ctx), NO_COLOR: '1', CI: '1' };
  if (!opts(ctx).configDir && !ctx.env.CLAUDE_CONFIG_DIR) delete (env as Record<string, string | undefined>).CLAUDE_CONFIG_DIR;
  const r = await ctx.proc.run(cmd, { env, cwd, timeoutMs: 90_000, input: '' });
  if (r.timedOut) return { error: errorObservation('timeout', 'claude /usage timed out') };
  const text = `${r.stdout}\n${r.stderr}`;
  if (/please run \/login|not logged in|invalid api key|authentication/i.test(text) && !/current session/i.test(text)) {
    return { error: errorObservation('auth_required', 'Claude Code is not signed in for this config dir. Run `claude` and /login.') };
  }
  const mapped = mapUsageText(r.stdout, ctx.now());
  if (!mapped.pools.length) {
    return { error: errorObservation('parse_error', `could not parse claude /usage output (exit ${r.code})`) };
  }
  return mapped;
}

export const claudeAdapter: Adapter = {
  id: 'claude',
  provider: 'anthropic',
  service: 'claude',
  title: 'Claude Code (status line + optional /usage probe)',
  defaultIntervalSeconds: 60,
  minIntervalSeconds: 30,
  method: 'official_output',
  confidence: 'official',
  async collect(ctx) {
    const o = opts(ctx);
    const dir = configDirOf(ctx);
    const identity = readClaudeIdentity(dir, ctx.env);
    const drop = readJsonFile<ClaudeDrop>(claudeDropPath(ctx.paths, dir));
    let pools: PoolObservation[] = [];
    const notes: string[] = [];
    if (drop?.rateLimits && drop.rateLimitsAt) {
      pools = mapStatuslineRateLimits(drop.rateLimits, drop.rateLimitsAt, drop.version);
    }
    let probeError: Observation | null = null;
    if (o.cliProbe) {
      const interval = Math.max(o.probeIntervalSeconds ?? 1800, 900) * 1000;
      const last = typeof ctx.state.lastProbeAt === 'string' ? new Date(ctx.state.lastProbeAt).getTime() : 0;
      if (ctx.force || ctx.now().getTime() - last >= interval) {
        ctx.state.lastProbeAt = ctx.now().toISOString();
        const res = await runProbe(ctx);
        if ('error' in res) probeError = res.error;
        else {
          // Probe pools override older status-line pools with the same key.
          const byKey = new Map(pools.map((p) => [p.key, p]));
          for (const p of res.pools) {
            const prev = byKey.get(p.key);
            if (!prev || prev.observedAt <= p.observedAt) byKey.set(p.key, p);
          }
          pools = [...byKey.values()];
          if (!identity.email && res.identity.email) identity.email = res.identity.email;
          if (!identity.stableId && res.identity.email) identity.stableId = res.identity.email;
          if (res.identity.plan) identity.plan = res.identity.plan;
        }
      }
    }
    if (pools.length) {
      if (probeError?.error) notes.push(`usage probe: ${probeError.error.message}`);
      return { status: 'ok', identity, pools, notes };
    }
    if (probeError) return { ...probeError, identity };
    if (!drop) {
      return {
        status: 'no_data',
        identity,
        error: { code: 'config', message: 'No status-line data yet. Run `aiusage claude install-statusline` and use Claude Code once.' },
        pools: [],
      };
    }
    return {
      status: 'no_data',
      identity,
      error: { code: 'unknown', message: 'Claude Code has not reported rate limits yet (requires a Pro/Max/Ultra session with at least one response).' },
      pools: [],
    };
  },
  async doctor(ctx) {
    const dir = configDirOf(ctx);
    const checks: DoctorCheck[] = [];
    const cmd = ctx.proc.resolve(opts(ctx).claudePath ?? 'claude', ['--version']);
    checks.push({ ok: !!cmd, label: 'claude CLI found', detail: cmd?.path ?? 'not on PATH (only needed for cliProbe)' });
    checks.push({ ok: true, label: 'config dir', detail: dir });
    const settings = readJsonFile<{ statusLine?: { command?: string } }>(join(dir, 'settings.json'));
    const installed = !!settings?.statusLine?.command?.includes('claude statusline');
    checks.push({ ok: installed, label: 'status-line bridge installed', detail: installed ? 'yes' : 'run: aiusage claude install-statusline' });
    const drop = readJsonFile<ClaudeDrop>(claudeDropPath(ctx.paths, dir));
    checks.push({ ok: !!drop?.rateLimits, label: 'status-line data received', detail: drop ? `last seen ${drop.lastSeenAt}` : 'none yet' });
    const id = readClaudeIdentity(dir, ctx.env);
    checks.push({ ok: !!id.stableId, label: 'account identity (.claude.json oauthAccount)', detail: id.stableId ? 'found' : 'not found (set "identity" in config to merge across devices)' });
    return checks;
  },
};
