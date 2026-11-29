/**
 * Antigravity adapter (Google).
 *
 *  1. statusline (default): the agy CLI's custom status-line JSON `quota` map,
 *     captured by `aiusage antigravity statusline`.
 *  2. usage probe (opt-in `cliProbe: true`): `agy -p /usage --output-format json`.
 *     Undocumented format → confidence official_unstable.
 *
 * Bucket names are not hard-coded: whatever groups/buckets agy reports (e.g.
 * "Gemini Models", model-specific pools) become separate pools.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Source, WindowKind } from '@aiusage/core';
import { antigravityDropPath, type AntigravityDrop } from '../bridge.js';
import { readJsonFile } from '../fsutil.js';
import {
  errorObservation,
  humanize,
  makePool,
  slug,
  toIso,
  type Adapter,
  type AdapterContext,
  type DoctorCheck,
  type Observation,
  type PoolObservation,
} from './types.js';

export interface AntigravityOptions {
  profile?: string;
  cliProbe?: boolean;
  probeIntervalSeconds?: number;
  agyPath?: string;
}

function opts(ctx: AdapterContext): AntigravityOptions {
  return ctx.account.options as AntigravityOptions;
}

export function windowFromName(name: string | null | undefined): { kind: WindowKind; seconds: number | null } {
  const n = (name ?? '').toLowerCase();
  if (/week/.test(n)) return { kind: 'weekly', seconds: 7 * 86400 };
  if (/(5h|five[_\s-]?hour|5[_\s-]?hour)/.test(n)) return { kind: 'rolling', seconds: 5 * 3600 };
  if (/day|daily/.test(n)) return { kind: 'daily', seconds: 86400 };
  if (/month/.test(n)) return { kind: 'monthly', seconds: null };
  return { kind: 'unknown', seconds: null };
}

const frac = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : null);

export function mapStatuslineQuota(drop: AntigravityDrop): PoolObservation[] {
  if (!drop.quota || !drop.quotaAt) return [];
  const source: Source = { adapter: 'antigravity', method: 'official_output', detail: 'statusline', ...(drop.version ? { clientVersion: drop.version } : {}) };
  const out: PoolObservation[] = [];
  for (const [bucket, q] of Object.entries(drop.quota)) {
    const f = frac(q.remaining_fraction);
    const w = windowFromName(bucket);
    let resetsAt = toIso(q.reset_time);
    if (!resetsAt && typeof q.reset_in_seconds === 'number') resetsAt = new Date(new Date(drop.quotaAt).getTime() + q.reset_in_seconds * 1000).toISOString();
    out.push(
      makePool({
        key: `antigravity.${slug(bucket)}`,
        label: humanize(bucket),
        unit: 'percent',
        windowKind: w.kind,
        windowSeconds: w.seconds,
        usedPercent: f === null ? null : (1 - f) * 100,
        resetsAt,
        observedAt: drop.quotaAt,
        source,
        confidence: 'official_unstable',
      }),
    );
  }
  return out;
}

/** Map `agy -p /usage --output-format json` report. Exported for tests. */
export function mapUsageReport(json: unknown, now: Date): PoolObservation[] | null {
  const r = json as any;
  if (!r || r.status !== 'SUCCESS' || r.command?.name !== 'usage') return null;
  const groups: any[] = Array.isArray(r.command?.data?.groups) ? r.command.data.groups : [];
  const observedAt = now.toISOString();
  const source: Source = { adapter: 'antigravity', method: 'official_cli', detail: 'usage-probe' };
  const out: PoolObservation[] = [];
  for (const g of groups) {
    const gname = String(g?.display_name ?? g?.name ?? 'Quota').slice(0, 60);
    for (const b of Array.isArray(g?.buckets) ? g.buckets : []) {
      const id = String(b?.bucket_id ?? b?.id ?? '').trim();
      if (!id) continue;
      const bname = String(b?.display_name ?? b?.name ?? id).slice(0, 60);
      const f = frac(b?.remaining_fraction ?? b?.remaining?.remaining_fraction);
      const w = windowFromName(b?.window ?? bname);
      out.push(
        makePool({
          key: `antigravity.${slug(id)}`,
          label: bname.toLowerCase().startsWith(gname.toLowerCase()) ? bname : `${gname}: ${bname}`,
          unit: 'percent',
          windowKind: w.kind,
          windowSeconds: w.seconds,
          usedPercent: f === null ? null : (1 - f) * 100,
          status: b?.disabled ? 'unavailable' : f === null ? 'unknown' : 'ok',
          resetsAt: toIso(b?.reset_time),
          observedAt,
          source,
          confidence: 'official_unstable',
        }),
      );
    }
  }
  return out;
}

async function probe(ctx: AdapterContext): Promise<PoolObservation[] | Observation> {
  const o = opts(ctx);
  const cmd = ctx.proc.resolve(o.agyPath ?? 'agy', ['-p', '/usage', '--output-format', 'json', '--print-timeout', '90s']);
  if (!cmd) return errorObservation('not_installed', 'agy CLI not found on PATH (set options.agyPath)');
  const cwd = join(ctx.paths.stateDir, 'agy-probe');
  mkdirSync(cwd, { recursive: true });
  const env = { ...ctx.env, AGY_CLI_DISABLE_AUTO_UPDATE: 'true', NO_COLOR: '1', BROWSER: process.platform === 'win32' ? 'none' : '/bin/false' };
  const r = await ctx.proc.run(cmd, { env, cwd, timeoutMs: 100_000, maxOutputBytes: 1024 * 1024 });
  if (r.timedOut) return errorObservation('timeout', 'agy /usage timed out');
  const start = r.stdout.indexOf('{');
  let json: unknown = null;
  try {
    json = JSON.parse(r.stdout.slice(start));
  } catch {
    /* fallthrough */
  }
  const pools = mapUsageReport(json, ctx.now());
  if (!pools) {
    if (/sign in|login|unauthenticated/i.test(r.stdout + r.stderr)) return errorObservation('auth_required', 'agy is not signed in. Run `agy` once.');
    return errorObservation('parse_error', `unexpected agy /usage output (exit ${r.code})`);
  }
  return pools;
}

export const antigravityAdapter: Adapter = {
  id: 'antigravity',
  provider: 'google',
  service: 'antigravity',
  title: 'Antigravity (agy status line + optional /usage probe)',
  defaultIntervalSeconds: 60,
  minIntervalSeconds: 30,
  method: 'official_output',
  confidence: 'official_unstable',
  async collect(ctx) {
    const o = opts(ctx);
    const drop = readJsonFile<AntigravityDrop>(antigravityDropPath(ctx.paths, o.profile));
    let pools = drop ? mapStatuslineQuota(drop) : [];
    let probeErr: Observation | null = null;
    if (o.cliProbe) {
      const interval = Math.max(o.probeIntervalSeconds ?? 1800, 900) * 1000;
      const last = typeof ctx.state.lastProbeAt === 'string' ? new Date(ctx.state.lastProbeAt).getTime() : 0;
      if (ctx.force || ctx.now().getTime() - last >= interval) {
        ctx.state.lastProbeAt = ctx.now().toISOString();
        const res = await probe(ctx);
        if (Array.isArray(res)) {
          const byKey = new Map(pools.map((p) => [p.key, p]));
          for (const p of res) byKey.set(p.key, p);
          pools = [...byKey.values()];
        } else probeErr = res;
      }
    }
    const identity = { stableId: drop?.email ?? null, email: drop?.email ?? null, plan: drop?.planTier ?? null };
    if (pools.length) return { status: 'ok', identity, pools, notes: probeErr?.error ? [`usage probe: ${probeErr.error.message}`] : [] };
    if (probeErr) return { ...probeErr, identity };
    return {
      status: 'no_data',
      identity,
      error: drop
        ? { code: 'unknown', message: 'agy has not reported quota yet.' }
        : { code: 'config', message: 'No status-line data yet. Run `aiusage antigravity install-statusline` and use agy once.' },
      pools: [],
    };
  },
  async doctor(ctx) {
    const o = opts(ctx);
    const checks: DoctorCheck[] = [];
    const cmd = ctx.proc.resolve(o.agyPath ?? 'agy', ['--version']);
    checks.push({ ok: !!cmd, label: 'agy CLI found', detail: cmd?.path ?? 'not on PATH' });
    const drop = readJsonFile<AntigravityDrop>(antigravityDropPath(ctx.paths, o.profile));
    checks.push({ ok: !!drop?.quota, label: 'status-line data received', detail: drop ? `last seen ${drop.lastSeenAt}` : 'none yet' });
    return checks;
  },
};
