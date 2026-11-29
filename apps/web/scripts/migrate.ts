// Apply database migrations: DATABASE_URL=postgres://... pnpm --filter @aiusage/web db:migrate
import { createDb } from '../src/server/db/client';

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is not set');
  process.exit(1);
}
const h = await createDb(url, { migrate: false });
const { migrate } = await import('../src/server/db/client');
const applied = await migrate(h.db);
console.log(applied.length ? `applied: ${applied.join(', ')}` : 'database is up to date');
await h.close();
