/**
 * OpenRouter adapter — official API:
 *   GET https://openrouter.ai/api/v1/key      (key limit / remaining)
 *   GET https://openrouter.ai/api/v1/credits  (account credits)
 * The API key is read from an environment variable at runtime (default
 * OPENROUTER_API_KEY). It is never written to the collector config or sent to the
 * AI Usage Dashboard cloud.
 */
import { safeErrorMessage } from '@aiusage/core';
import { errorObservation, makePool, type Adapter, type PoolObservation } from './types.js';

export interface OpenRouterOptions {
  apiKeyEnv?: string;
  baseUrl?: string;
}

export function mapOpenRouter(key: any, credits: any, observedAt: string): PoolObservation[] {
  const source = { adapter: 'openrouter', method: 'official_api' as const, detail: 'api/v1' };
  const pools: PoolObservation[] = [];
  const d = key?.data;
  if (d && typeof d === 'object') {
    const limit = typeof d.limit === 'number' ? d.limit : null;
    const reset = typeof d.limit_reset === 'string' ? d.limit_reset : null;
    const kind = reset === 'daily' || reset === 'weekly' || reset === 'monthly' ? reset : limit === null ? 'none' : 'unknown';
    pools.push(
      makePool({
        key: 'openrouter.key_limit',
        label: 'API key limit',
        unit: 'usd',
        windowKind: kind,
        limit,
        remaining: typeof d.limit_remaining === 'number' ? d.limit_remaining : null,
        status: limit === null ? 'unlimited' : undefined,
        observedAt,
        source,
        confidence: 'official',
      }),
    );
  }
  const c = credits?.data;
  if (c && typeof c.total_credits === 'number' && typeof c.total_usage === 'number') {
    pools.push(
      makePool({
        key: 'openrouter.credits',
        label: 'Credits',
        unit: 'usd',
        windowKind: 'none',
        limit: c.total_credits,
        used: c.total_usage,
        remaining: Math.max(0, c.total_credits - c.total_usage),
        observedAt,
        source,
        confidence: 'official',
      }),
    );
  }
  return pools;
}

export const openrouterAdapter: Adapter = {
  id: 'openrouter',
  provider: 'openrouter',
  service: 'api',
  title: 'OpenRouter (official API)',
  defaultIntervalSeconds: 900,
  minIntervalSeconds: 300,
  method: 'official_api',
  confidence: 'official',
  async collect(ctx) {
    const o = ctx.account.options as OpenRouterOptions;
    const envName = o.apiKeyEnv ?? 'OPENROUTER_API_KEY';
    const apiKey = ctx.env[envName];
    if (!apiKey) return errorObservation('auth_required', `Environment variable ${envName} is not set`);
    const base = (o.baseUrl ?? 'https://openrouter.ai/api/v1').replace(/\/$/, '');
    const get = async (path: string) => {
      const res = await ctx.fetch(`${base}${path}`, { headers: { Authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(20_000) });
      if (res.status === 401 || res.status === 403) throw Object.assign(new Error(`HTTP ${res.status}`), { auth: true });
      if (res.status === 429) throw Object.assign(new Error('HTTP 429'), { rate: true });
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${path}`);
      return res.json();
    };
    try {
      const key = await get('/key');
      let credits: unknown = null;
      try {
        credits = await get('/credits');
      } catch {
        /* credits endpoint may require a different key type */
      }
      const pools = mapOpenRouter(key, credits, ctx.now().toISOString());
      const label = (key as any)?.data?.label;
      return { status: pools.length ? 'ok' : 'no_data', identity: { stableId: ctx.account.identity ?? (typeof label === 'string' ? label : null) }, pools };
    } catch (err: any) {
      if (err?.auth) return errorObservation('auth_required', err);
      if (err?.rate) return errorObservation('rate_limited', err);
      return errorObservation('network', safeErrorMessage(err));
    }
  },
};
