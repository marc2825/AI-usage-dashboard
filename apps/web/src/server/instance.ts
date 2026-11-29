import { mkdirSync } from 'node:fs';
import { createApi } from './api';
import type { Deps } from './context';
import { createDb } from './db/client';
import { loadEnv } from './env';

type G = typeof globalThis & { __aiusageDeps?: Promise<Deps> };

/** Process-wide dependencies (DB pool), reused across requests and hot reloads. */
export function getDeps(): Promise<Deps> {
  const g = globalThis as G;
  if (!g.__aiusageDeps) {
    g.__aiusageDeps = (async () => {
      const env = loadEnv();
      const isPglite = env.DATABASE_URL.startsWith('pglite:') && env.DATABASE_URL !== 'pglite:memory';
      if (isPglite) mkdirSync(env.DATABASE_URL.slice('pglite:'.length).replace(/^\/\//, ''), { recursive: true });
      // PGlite migrates on start; for Postgres run `pnpm db:migrate` (or set AUTO_MIGRATE=true).
      const handle = await createDb(env.DATABASE_URL, { migrate: env.DATABASE_URL.startsWith('pglite') || process.env.AUTO_MIGRATE === 'true' });
      return { db: handle.db, env, now: () => new Date() };
    })().catch((err) => {
      delete g.__aiusageDeps;
      throw err;
    });
  }
  return g.__aiusageDeps;
}

export const api = createApi(getDeps);
