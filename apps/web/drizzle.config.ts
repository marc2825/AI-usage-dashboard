import { defineConfig } from 'drizzle-kit';

// Used only to (re)generate SQL from the schema during development:
//   pnpm --filter @aiusage/web db:generate
// The runtime applies the embedded migrations in src/server/db/migrations.ts.
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/server/db/schema.ts',
  out: './drizzle',
});
