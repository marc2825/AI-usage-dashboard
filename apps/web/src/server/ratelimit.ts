import { sql } from 'drizzle-orm';
import type { Deps } from './context';
import { HttpError } from './http';

/**
 * Fixed-window rate limiter stored in the database so it works across serverless
 * instances. Throws 429 with Retry-After when exceeded.
 */
export async function checkRate(deps: Deps, key: string, limit: number, windowSeconds: number): Promise<void> {
  const now = deps.now();
  const cutoff = new Date(now.getTime() - windowSeconds * 1000);
  const res = (await deps.db.execute(sql`
    INSERT INTO rate_limits (key, window_start, count) VALUES (${key}, ${now.toISOString()}, 1)
    ON CONFLICT (key) DO UPDATE SET
      count = CASE WHEN rate_limits.window_start < ${cutoff.toISOString()} THEN 1 ELSE rate_limits.count + 1 END,
      window_start = CASE WHEN rate_limits.window_start < ${cutoff.toISOString()} THEN ${now.toISOString()}::timestamptz ELSE rate_limits.window_start END
    RETURNING count, window_start
  `)) as unknown as { rows?: Array<{ count: number; window_start: string | Date }> } | Array<{ count: number; window_start: string | Date }>;
  const row = (Array.isArray(res) ? res : res.rows ?? [])[0];
  if (row && Number(row.count) > limit) {
    const start = new Date(row.window_start).getTime();
    const retry = Math.max(1, Math.ceil((start + windowSeconds * 1000 - now.getTime()) / 1000));
    throw new HttpError(429, 'too many requests', { 'retry-after': String(retry) });
  }
}
