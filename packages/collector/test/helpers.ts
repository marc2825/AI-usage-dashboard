import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { ProcessApi } from '../src/adapters/types.js';
import { AccountConfig, defaultConfig, saveConfig, type CollectorConfig } from '../src/config.js';
import { nullLogger } from '../src/log.js';
import { resolvePaths, type Paths } from '../src/paths.js';
import { runCommand } from '../src/process.js';

export const FIXTURES = fileURLToPath(new URL('./fixtures/', import.meta.url));

export function tempPaths(): Paths {
  const dir = mkdtempSync(join(tmpdir(), 'aiusage-test-'));
  return resolvePaths({ AIUSAGE_HOME: dir });
}

/** ProcessApi that maps command names to node fixture scripts. */
export function fakeProc(map: Record<string, string>, extraEnv: NodeJS.ProcessEnv = {}): ProcessApi {
  return {
    resolve(name, args) {
      const script = map[name];
      if (!script) return null;
      return { command: process.execPath, args: [join(FIXTURES, script), ...args], path: script };
    },
    run(cmd, opts) {
      return runCommand(cmd, { ...opts, env: { ...opts.env, ...extraEnv } });
    },
    spawn(cmd, opts) {
      return spawn(cmd.command, cmd.args, { env: { ...process.env, ...opts.env, ...extraEnv }, cwd: opts.cwd, stdio: ['pipe', 'pipe', 'pipe'] });
    },
  };
}

export function makeConfig(paths: Paths, accounts: Array<Record<string, unknown>>, patch: Partial<CollectorConfig> = {}): CollectorConfig {
  const c: CollectorConfig = { ...defaultConfig(), deviceName: 'test-pc', accounts: accounts.map((a) => AccountConfig.parse(a)), ...patch };
  saveConfig(paths, c);
  return c;
}

export const log = nullLogger;
