/**
 * CodexBar import adapter (opt-in) — runs the CodexBar CLI (macOS/Linux
 * `codexbar`, or the Win-CodexBar CLI on Windows) and imports its JSON output:
 *   codexbar usage --provider <id> --format json --json-only
 * CodexBar may use unofficial endpoints, cookies or OAuth tokens depending on its own
 * configuration; values are therefore marked `imported` with the original source.
 */
import { windowKindFromSeconds, windowLabelFromSeconds, type Source } from '@aiusage/core';
import { errorObservation, makePool, slug, toIso, type Adapter, type PoolObservation } from './types.js';

export interface CodexbarOptions {
  codexbarPath?: string;
  /** CodexBar provider id, e.g. "codex", "claude", "gemini", "cursor". */
  codexbarProvider: string;
  /** Optional CodexBar --source (auto|oauth|cli|web|api...). */
  codexbarSource?: string;
  timeoutSeconds?: number;
}

/** Canonical keys so CodexBar data for Codex/Claude lines up with native adapters. */
const CANON: Record<string, { primary: string; secondary: string; tertiary?: string }> = {
  codex: { primary: 'codex.primary', secondary: 'codex.secondary' },
  claude: { primary: 'session', secondary: 'weekly_all', tertiary: 'weekly_sonnet' },
};

interface CbWindow {
  usedPercent?: number;
  windowMinutes?: number | null;
  resetsAt?: string | null;
  resetDescription?: string | null;
}

export function mapCodexbarEntry(entry: any, provider: string, now: Date): { pools: PoolObservation[]; email: string | null; plan: string | null } | null {
  if (!entry || typeof entry !== 'object' || !entry.usage) return null;
  const u = entry.usage;
  const observedAt = toIso(u.updatedAt) ?? now.toISOString();
  const source: Source = { adapter: 'codexbar', method: 'import', detail: `codexbar:${String(entry.source ?? 'unknown').slice(0, 40)}`, ...(entry.version ? { clientVersion: String(entry.version).slice(0, 40) } : {}) };
  const canon = CANON[provider];
  const pools: PoolObservation[] = [];
  const add = (slot: 'primary' | 'secondary' | 'tertiary', w: CbWindow | null | undefined) => {
    if (!w || typeof w.usedPercent !== 'number') return;
    const secs = typeof w.windowMinutes === 'number' ? w.windowMinutes * 60 : null;
    pools.push(
      makePool({
        key: canon?.[slot] ?? `codexbar.${slug(provider)}.${slot}`,
        label: windowLabelFromSeconds(secs) ?? (slot === 'primary' ? 'Session' : slot === 'secondary' ? 'Weekly' : 'Additional'),
        unit: 'percent',
        windowKind: windowKindFromSeconds(secs),
        windowSeconds: secs,
        usedPercent: w.usedPercent,
        resetsAt: toIso(w.resetsAt),
        resetText: w.resetsAt ? null : w.resetDescription ?? null,
        observedAt,
        source,
        confidence: 'imported',
      }),
    );
  };
  add('primary', u.primary);
  add('secondary', u.secondary);
  add('tertiary', u.tertiary);
  for (const x of Array.isArray(u.extraRateWindows) ? u.extraRateWindows : []) {
    const w: CbWindow | undefined = x?.window;
    if (!w || typeof w.usedPercent !== 'number') continue;
    const secs = typeof w.windowMinutes === 'number' ? w.windowMinutes * 60 : null;
    pools.push(
      makePool({
        key: `codexbar.${slug(provider)}.${slug(String(x.id ?? x.title ?? 'extra'))}`,
        label: String(x.title ?? x.id ?? 'Extra').slice(0, 80),
        unit: 'percent',
        windowKind: windowKindFromSeconds(secs),
        windowSeconds: secs,
        usedPercent: w.usedPercent,
        resetsAt: toIso(w.resetsAt),
        observedAt,
        source,
        confidence: 'imported',
      }),
    );
  }
  if (entry.credits && typeof entry.credits.remaining === 'number') {
    pools.push(
      makePool({
        key: provider === 'codex' ? 'codex.credits' : `codexbar.${slug(provider)}.credits`,
        label: 'Credits',
        unit: 'credits',
        windowKind: 'none',
        remaining: entry.credits.remaining,
        observedAt: toIso(entry.credits.updatedAt) ?? observedAt,
        source,
        confidence: 'imported',
      }),
    );
  }
  const email = u.identity?.accountEmail ?? u.accountEmail ?? null;
  const plan = u.identity?.loginMethod ?? u.loginMethod ?? null;
  return { pools, email: typeof email === 'string' ? email : null, plan: typeof plan === 'string' ? plan : null };
}

export const codexbarAdapter: Adapter = {
  id: 'codexbar',
  provider: null,
  service: null,
  title: 'CodexBar CLI import (opt-in)',
  defaultIntervalSeconds: 600,
  minIntervalSeconds: 120,
  method: 'import',
  confidence: 'imported',
  async collect(ctx) {
    const o = ctx.account.options as unknown as CodexbarOptions;
    if (!o.codexbarProvider) return errorObservation('config', 'options.codexbarProvider is required (e.g. "gemini")', 'error');
    const args = ['usage', '--provider', o.codexbarProvider, '--format', 'json', '--json-only'];
    if (o.codexbarSource) args.push('--source', o.codexbarSource);
    const cmd = ctx.proc.resolve(o.codexbarPath ?? 'codexbar', args);
    if (!cmd) return errorObservation('not_installed', 'codexbar CLI not found on PATH (set options.codexbarPath)');
    const r = await ctx.proc.run(cmd, { timeoutMs: Math.min((o.timeoutSeconds ?? 120) * 1000, 300_000), env: ctx.env });
    if (r.timedOut) return errorObservation('timeout', 'codexbar timed out');
    let json: any;
    try {
      json = JSON.parse(r.stdout);
    } catch {
      return errorObservation('parse_error', `codexbar returned non-JSON output (exit ${r.code})`);
    }
    const entries: any[] = Array.isArray(json) ? json : [json];
    const entry = entries.find((e) => e?.provider === o.codexbarProvider) ?? entries[0];
    if (entry?.error) return errorObservation('unknown', String(entry.error.message ?? entry.error));
    const mapped = mapCodexbarEntry(entry, o.codexbarProvider, ctx.now());
    if (!mapped || !mapped.pools.length) return errorObservation('parse_error', 'codexbar output contained no usage windows');
    return { status: 'ok', identity: { stableId: mapped.email, email: mapped.email, plan: mapped.plan }, pools: mapped.pools };
  },
};
