/**
 * Manual adapter — values typed in by the user (`aiusage manual set ...`).
 * Used for services without a machine-readable official source (ChatGPT web,
 * Gemini app, Google AI credits, Grok web, ...). Each value keeps the time it was
 * entered so it is shown as stale like any other observation.
 */
import { z } from 'zod';
import { QuotaUnit, WindowKind } from '@aiusage/core';
import { makePool, type Adapter } from './types.js';

export const ManualPool = z.object({
  key: z.string().regex(/^[a-z0-9][a-z0-9._:-]{0,119}$/i),
  label: z.string().min(1).max(120),
  unit: QuotaUnit.default('percent'),
  windowKind: WindowKind.default('unknown'),
  used: z.number().min(0).nullable().optional(),
  limit: z.number().min(0).nullable().optional(),
  remaining: z.number().min(0).nullable().optional(),
  usedPercent: z.number().min(0).max(10000).nullable().optional(),
  unlimited: z.boolean().optional(),
  resetsAt: z.string().nullable().optional(),
  updatedAt: z.string(),
  parentKey: z.string().optional(),
});
export type ManualPool = z.infer<typeof ManualPool>;

export const manualAdapter: Adapter = {
  id: 'manual',
  provider: null,
  service: null,
  title: 'Manual entry',
  defaultIntervalSeconds: 300,
  minIntervalSeconds: 30,
  method: 'manual',
  confidence: 'manual',
  async collect(ctx) {
    const raw = (ctx.account.options.pools ?? []) as unknown[];
    const pools = raw
      .map((p) => ManualPool.safeParse(p))
      .filter((r) => r.success)
      .map((r) => {
        const p = r.data;
        return makePool({
          key: p.key,
          label: p.label,
          unit: p.unit,
          windowKind: p.windowKind,
          used: p.used ?? null,
          limit: p.limit ?? null,
          remaining: p.remaining ?? null,
          usedPercent: p.usedPercent ?? null,
          status: p.unlimited ? 'unlimited' : undefined,
          resetsAt: p.resetsAt ?? null,
          parentKey: p.parentKey ?? null,
          observedAt: p.updatedAt,
          source: { adapter: 'manual', method: 'manual' },
          confidence: 'manual',
        });
      });
    return {
      status: pools.length ? 'ok' : 'no_data',
      identity: { stableId: ctx.account.identity ?? null, plan: ctx.account.plan ?? null },
      pools,
      ...(pools.length ? {} : { error: { code: 'config' as const, message: 'No manual values yet. Use `aiusage manual set`.' } }),
    };
  },
};
