/**
 * Grok adapter (xAI) — official Grok Build CLI over ACP:
 *   grok agent stdio  -> initialize -> `_x.ai/billing`
 * `_x.ai/billing` is an undocumented vendor extension → confidence official_unstable.
 * ~/.grok/auth.json is never read; identity comes from the account config.
 */
import { tmpdir } from 'node:os';
import { windowKindFromSeconds, type Source } from '@aiusage/core';
import { RpcError, RpcTimeoutError, StdioRpcClient } from '../jsonrpc.js';
import { VERSION } from '../paths.js';
import { errorObservation, makePool, slug, toIso, type Adapter, type AdapterContext, type PoolObservation } from './types.js';

export interface GrokOptions {
  grokPath?: string;
  timeoutSeconds?: number;
}

const numVal = (v: any): number | null => {
  const x = typeof v === 'object' && v !== null ? v.val : v;
  const n = typeof x === 'string' ? Number(x) : x;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
};

/** Map a `_x.ai/billing` result. Exported for tests. */
export function mapGrokBilling(result: any, observedAt: string): { pools: PoolObservation[]; plan: string | null } {
  const source: Source = { adapter: 'grok', method: 'official_cli', detail: 'acp-billing' };
  const cfg = result?.config ?? result ?? {};
  const pools: PoolObservation[] = [];
  let percent: number | null = typeof cfg.creditUsagePercent === 'number' ? cfg.creditUsagePercent : null;
  const cap = numVal(cfg.onDemandCap);
  const used = numVal(cfg.onDemandUsed);
  if (percent === null && cap && cap > 0 && used !== null) percent = (used / cap) * 100;
  const start = toIso(cfg.currentPeriod?.start ?? cfg.billingPeriodStart);
  const end = toIso(cfg.currentPeriod?.end ?? cfg.billingPeriodEnd);
  const seconds = start && end ? (new Date(end).getTime() - new Date(start).getTime()) / 1000 : null;
  const kind = seconds && seconds > 0 ? windowKindFromSeconds(seconds) : 'unknown';
  // Legacy payload: { monthlyLimit, usage: { totalUsed } }
  const legacyLimit = numVal(result?.monthlyLimit);
  const legacyUsed = numVal(result?.usage?.totalUsed);
  if (percent !== null || end || legacyLimit !== null) {
    pools.push(
      makePool({
        key: 'grok.usage',
        label: kind === 'weekly' ? 'Weekly usage' : kind === 'monthly' ? 'Monthly usage' : 'Usage',
        unit: legacyLimit !== null ? 'credits' : 'percent',
        windowKind: legacyLimit !== null ? 'monthly' : kind,
        windowSeconds: seconds && seconds > 0 ? seconds : null,
        sharedWith: ['grok', 'grok-build', 'xai-api'],
        usedPercent: percent,
        used: legacyLimit !== null ? legacyUsed : null,
        limit: legacyLimit,
        resetsAt: end,
        observedAt,
        source,
        confidence: 'official_unstable',
      }),
    );
  }
  const products = Array.isArray(cfg.productUsage) ? cfg.productUsage : [];
  for (const p of products) {
    if (typeof p?.product !== 'string' || typeof p?.usagePercent !== 'number') continue;
    pools.push(
      makePool({
        key: `grok.product.${slug(p.product)}`,
        label: p.product.slice(0, 60),
        unit: 'percent',
        windowKind: kind,
        parentKey: 'grok.usage',
        usedPercent: p.usagePercent,
        resetsAt: end,
        observedAt,
        source,
        confidence: 'official_unstable',
      }),
    );
  }
  if (cfg.prepaidBalance && typeof cfg.prepaidBalance === 'object') {
    const cents = numVal(cfg.prepaidBalance) ?? (Object.keys(cfg.prepaidBalance).length === 0 ? 0 : null);
    if (cents !== null) {
      pools.push(
        makePool({ key: 'grok.prepaid', label: 'Prepaid balance', unit: 'usd', windowKind: 'none', remaining: cents / 100, observedAt, source, confidence: 'official_unstable' }),
      );
    }
  }
  const plan = (result?.subscription_tier ?? cfg.subscriptionTier ?? result?.subscriptionTier ?? null) as string | null;
  return { pools, plan: typeof plan === 'string' ? plan : null };
}

export const grokAdapter: Adapter = {
  id: 'grok',
  provider: 'xai',
  service: 'grok-build',
  title: 'Grok Build CLI (ACP billing, experimental)',
  defaultIntervalSeconds: 900,
  minIntervalSeconds: 300,
  method: 'official_cli',
  confidence: 'official_unstable',
  async collect(ctx: AdapterContext) {
    const o = ctx.account.options as GrokOptions;
    const timeout = Math.min(Math.max((o.timeoutSeconds ?? 30) * 1000, 5000), 120_000);
    const cmd = ctx.proc.resolve(o.grokPath ?? 'grok', ['agent', 'stdio']);
    if (!cmd) return errorObservation('not_installed', 'grok CLI not found on PATH (set options.grokPath)');
    const child = ctx.proc.spawn(cmd, { env: { ...ctx.env, NO_COLOR: '1' }, cwd: tmpdir() });
    const rpc = new StdioRpcClient(child, { jsonrpc2: true });
    try {
      const initParams = (pv: number | string) => ({
        protocolVersion: pv,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: { name: 'aiusage', version: VERSION },
      });
      try {
        await rpc.request('initialize', initParams(1), timeout);
      } catch (err) {
        if (err instanceof RpcError && err.code === -32602) await rpc.request('initialize', initParams('1'), timeout);
        else throw err;
      }
      let result: unknown;
      try {
        result = await rpc.request('_x.ai/billing', {}, timeout);
      } catch (err) {
        if (err instanceof RpcError && err.code === -32601) return errorObservation('unsupported', 'This Grok CLI does not expose billing information (_x.ai/billing).');
        if (err instanceof RpcError && /auth|login|sign/i.test(err.message)) return errorObservation('auth_required', 'Grok CLI is not signed in. Run `grok` and sign in.');
        throw err;
      }
      const { pools, plan } = mapGrokBilling(result, ctx.now().toISOString());
      return {
        status: pools.length ? 'ok' : 'no_data',
        identity: { plan },
        pools,
        ...(pools.length ? {} : { error: { code: 'unknown' as const, message: 'Grok CLI returned no usage information' } }),
      };
    } catch (err) {
      return errorObservation(err instanceof RpcTimeoutError ? 'timeout' : 'process_failed', err);
    } finally {
      rpc.close();
    }
  },
};
