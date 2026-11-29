/**
 * Install/uninstall the status-line bridges into Claude Code / Antigravity settings.
 * The previous status-line command is preserved (wrapped) and restored on uninstall.
 * A timestamped backup of the settings file is written before every change.
 */
import { copyFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { decodeWrap, encodeWrap } from './bridge.js';
import { readJsonFile, writeJsonFile } from './fsutil.js';
import { expandHome } from './paths.js';

export interface InstallResult {
  file: string;
  changed: boolean;
  backup?: string;
  command?: string;
  message: string;
}

function backup(file: string): string | undefined {
  if (!existsSync(file)) return undefined;
  const b = `${file}.aiusage-backup-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  copyFileSync(file, b);
  return b;
}

const WRAP_RE = /--wrap-b64\s+([A-Za-z0-9_-]+)/;

export function installStatusLine(kind: 'claude' | 'antigravity', opts: { configDir?: string; selfCommand?: string; profile?: string }): InstallResult {
  const self = opts.selfCommand ?? 'aiusage';
  const file =
    kind === 'claude'
      ? join(expandHome(opts.configDir ?? process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude')), 'settings.json')
      : join(expandHome(opts.configDir ?? join(homedir(), '.gemini', 'antigravity-cli')), 'settings.json');
  const cfg = (readJsonFile<Record<string, any>>(file) ?? {}) as Record<string, any>;
  const sl = (cfg.statusLine ?? {}) as Record<string, any>;
  const existing: string | undefined = typeof sl.command === 'string' ? sl.command : undefined;
  if (existing && existing.includes(`${kind} statusline`) && existing.includes('aiusage')) {
    return { file, changed: false, command: existing, message: 'already installed' };
  }
  const profileArg = kind === 'antigravity' && opts.profile ? ` --profile ${opts.profile.replace(/[^a-z0-9_-]/gi, '')}` : '';
  const command = `${self} ${kind} statusline${profileArg}${existing ? ` --wrap-b64 ${encodeWrap(existing)}` : ''}`;
  const b = backup(file);
  cfg.statusLine = kind === 'claude' ? { ...sl, type: 'command', command } : { ...sl, type: 'command', command, enabled: true, stack_with_default: sl.stack_with_default ?? !existing };
  writeJsonFile(file, cfg);
  return { file, changed: true, backup: b, command, message: existing ? 'installed (previous command is wrapped and still displayed)' : 'installed' };
}

export function uninstallStatusLine(kind: 'claude' | 'antigravity', opts: { configDir?: string }): InstallResult {
  const file =
    kind === 'claude'
      ? join(expandHome(opts.configDir ?? process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude')), 'settings.json')
      : join(expandHome(opts.configDir ?? join(homedir(), '.gemini', 'antigravity-cli')), 'settings.json');
  const cfg = readJsonFile<Record<string, any>>(file);
  const cmd: string | undefined = cfg?.statusLine?.command;
  if (!cfg || !cmd || !cmd.includes(`${kind} statusline`)) return { file, changed: false, message: 'not installed' };
  const b = backup(file);
  const m = WRAP_RE.exec(cmd);
  if (m) cfg.statusLine = { ...cfg.statusLine, command: decodeWrap(m[1]!) };
  else if (kind === 'antigravity') cfg.statusLine = { enabled: true };
  else delete cfg.statusLine;
  writeJsonFile(file, cfg);
  return { file, changed: true, backup: b, message: m ? 'restored previous status-line command' : 'removed' };
}
