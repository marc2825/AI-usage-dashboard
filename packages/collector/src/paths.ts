import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { existsSync, readFileSync } from 'node:fs';

declare const __AIUSAGE_VERSION__: string | undefined;
export const VERSION: string = typeof __AIUSAGE_VERSION__ === 'string' ? __AIUSAGE_VERSION__ : '0.1.0-dev';

export interface Paths {
  configDir: string;
  stateDir: string;
  configFile: string;
  secretsFile: string;
  stateFile: string;
  outboxFile: string;
  historyFile: string;
  bridgeDir: string;
  logFile: string;
  lockFile: string;
  adapterStateDir: string;
}

export function expandHome(p: string): string {
  if (p === '~') return homedir();
  if (p.startsWith('~/') || p.startsWith('~\\')) return join(homedir(), p.slice(2));
  return p;
}

export function normalizePath(p: string): string {
  const r = resolve(expandHome(p));
  return process.platform === 'win32' ? r.toLowerCase() : r;
}

/**
 * Resolve config/state directories.
 * - AIUSAGE_HOME overrides both (used by tests and portable installs)
 * - Windows: %APPDATA%\aiusage (config), %LOCALAPPDATA%\aiusage (state)
 * - others: $XDG_CONFIG_HOME/aiusage, $XDG_STATE_HOME/aiusage
 */
export function resolvePaths(env: Record<string, string | undefined> = process.env): Paths {
  let configDir: string;
  let stateDir: string;
  if (env.AIUSAGE_HOME) {
    configDir = resolve(expandHome(env.AIUSAGE_HOME));
    stateDir = join(configDir, 'state');
  } else if (process.platform === 'win32') {
    const appData = env.APPDATA ?? join(homedir(), 'AppData', 'Roaming');
    const local = env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local');
    configDir = join(appData, 'aiusage');
    stateDir = join(local, 'aiusage');
  } else {
    configDir = join(env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'aiusage');
    stateDir = join(env.XDG_STATE_HOME ?? join(homedir(), '.local', 'state'), 'aiusage');
  }
  return {
    configDir,
    stateDir,
    configFile: join(configDir, 'config.json'),
    secretsFile: join(configDir, 'secrets.json'),
    stateFile: join(stateDir, 'state.json'),
    outboxFile: join(stateDir, 'outbox.ndjson'),
    historyFile: join(stateDir, 'history.ndjson'),
    bridgeDir: join(stateDir, 'bridge'),
    logFile: join(stateDir, 'collector.log'),
    lockFile: join(stateDir, 'daemon.lock'),
    adapterStateDir: join(stateDir, 'adapters'),
  };
}

/** Detect WSL so the platform reported to the server is meaningful. */
export function detectPlatform(): 'win32' | 'darwin' | 'linux' | 'wsl' | 'other' {
  if (process.platform === 'win32') return 'win32';
  if (process.platform === 'darwin') return 'darwin';
  if (process.platform === 'linux') {
    try {
      if (existsSync('/proc/version') && /microsoft/i.test(readFileSync('/proc/version', 'utf8'))) return 'wsl';
    } catch {
      /* ignore */
    }
    return 'linux';
  }
  return 'other';
}
