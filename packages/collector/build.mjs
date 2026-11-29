// Bundles the collector into a single ESM file runnable with `node dist/aiusage.mjs`.
import { build } from 'esbuild';
import { readFileSync, chmodSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
await build({
  entryPoints: ['src/cli.ts'],
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  outfile: 'dist/aiusage.mjs',
  banner: { js: '#!/usr/bin/env node\nimport { createRequire as __cr } from "node:module"; const require = __cr(import.meta.url);' },
  define: { __AIUSAGE_VERSION__: JSON.stringify(pkg.version) },
  legalComments: 'external',
  logLevel: 'info',
});
chmodSync('dist/aiusage.mjs', 0o755);
