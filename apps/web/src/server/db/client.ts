/**
 * Database connection factory.
 *  - postgres://… / postgresql://…  → postgres.js (Neon, Supabase, any Postgres)
 *  - pglite:<dir>                    → embedded PGlite persisted to <dir> (self-host, local-only)
 *  - pglite:memory / memory:         → in-memory PGlite (tests, demos)
 */
import { sql } from 'drizzle-orm';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import { MIGRATIONS } from './migrations.generated';
import * as schema from './schema';

export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

export interface DbHandle {
  db: Db;
  kind: 'postgres' | 'pglite';
  close(): Promise<void>;
}

export async function migrate(db: Db): Promise<string[]> {
  const applied: string[] = [];
  await db.execute(sql.raw('CREATE TABLE IF NOT EXISTS "_aiusage_migrations" ("id" text PRIMARY KEY, "applied_at" timestamptz NOT NULL DEFAULT now())'));
  await db.transaction(async (tx) => {
    // Serialize concurrent migrators (several serverless instances may start at once).
    await tx.execute(sql.raw('SELECT pg_advisory_xact_lock(727172001)'));
    const rows = (await tx.execute(sql.raw('SELECT id FROM "_aiusage_migrations"'))) as unknown as { rows?: Array<{ id: string }> } | Array<{ id: string }>;
    const done = new Set((Array.isArray(rows) ? rows : rows.rows ?? []).map((r) => r.id));
    for (const m of MIGRATIONS) {
      if (done.has(m.id)) continue;
      for (const stmt of m.statements) await tx.execute(sql.raw(stmt));
      await tx.execute(sql`INSERT INTO "_aiusage_migrations" ("id") VALUES (${m.id})`);
      applied.push(m.id);
    }
  });
  return applied;
}

export async function createDb(url: string, opts: { migrate?: boolean } = {}): Promise<DbHandle> {
  if (url.startsWith('pglite:') || url === 'memory:') {
    const { PGlite } = await import('@electric-sql/pglite');
    const { drizzle } = await import('drizzle-orm/pglite');
    const target = url === 'memory:' ? 'memory' : url.slice('pglite:'.length).replace(/^\/\//, '');
    const client = target === 'memory' ? new PGlite() : new PGlite(target);
    const db = drizzle(client, { schema }) as unknown as Db;
    if (opts.migrate !== false) await migrate(db);
    return { db, kind: 'pglite', close: () => client.close() };
  }
  if (/^postgres(ql)?:\/\//.test(url)) {
    const { default: postgres } = await import('postgres');
    const { drizzle } = await import('drizzle-orm/postgres-js');
    const local = /@(localhost|127\.0\.0\.1|\[::1\]|postgres|db)(:|\/)/.test(url);
    const client = postgres(url, {
      max: Number(process.env.DATABASE_POOL_MAX ?? 5),
      prepare: false, // compatible with pooled (pgbouncer) endpoints such as Neon "-pooler"
      idle_timeout: 20,
      connect_timeout: 15,
      ssl: local || /sslmode=disable/.test(url) ? false : 'require',
    });
    const db = drizzle(client, { schema }) as unknown as Db;
    if (opts.migrate) await migrate(db);
    return { db, kind: 'postgres', close: () => client.end() };
  }
  throw new Error('DATABASE_URL must start with postgres://, postgresql:// or pglite:');
}
