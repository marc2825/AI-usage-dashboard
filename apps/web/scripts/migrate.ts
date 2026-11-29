// Apply database migrations:
//   DATABASE_URL=postgres://... pnpm --filter @aiusage/web db:migrate
// With --if-configured (used by `vercel-build`) a missing/embedded DATABASE_URL is skipped.
import { createDb, migrate } from '../src/server/db/client';

const url = process.env.DATABASE_URL;
const optional = process.argv.includes('--if-configured');
if (!url || !/^postgres(ql)?:\/\//.test(url)) {
  if (optional) {
    console.log('migrate: no Postgres DATABASE_URL at build time — skipped (PGlite migrates on start).');
    process.exit(0);
  }
  console.error('DATABASE_URL must be a postgres:// URL');
  process.exit(1);
}
const h = await createDb(url, { migrate: false });
try {
  const applied = await migrate(h.db);
  console.log(applied.length ? `migrate: applied ${applied.join(', ')}` : 'migrate: database is up to date');
} finally {
  await h.close();
}
