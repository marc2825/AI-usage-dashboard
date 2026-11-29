import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { delimiter, isAbsolute, join, extname } from 'node:path';
import { expandHome } from './paths.js';

export interface ResolvedCommand {
  command: string;
  args: string[];
  /** Resolved file path, for diagnostics. */
  path: string;
}

function isFile(p: string): boolean {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

/** Find an executable on PATH (honours PATHEXT on Windows). Returns null if not found. */
export function which(name: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const expanded = expandHome(name);
  if (isAbsolute(expanded) || expanded.includes('/') || expanded.includes('\\')) {
    if (isFile(expanded)) return expanded;
    if (process.platform === 'win32') {
      for (const ext of ['.exe', '.cmd', '.bat']) if (isFile(expanded + ext)) return expanded + ext;
    }
    return null;
  }
  const dirs = (env.PATH ?? env.Path ?? '').split(delimiter).filter(Boolean);
  const exts =
    process.platform === 'win32'
      ? (env.PATHEXT ?? '.EXE;.CMD;.BAT;.COM').split(';').map((e) => e.toLowerCase())
      : [''];
  for (const dir of dirs) {
    for (const ext of exts) {
      const p = join(dir, name + ext);
      if (isFile(p)) return p;
    }
    if (process.platform === 'win32' && extname(name) && isFile(join(dir, name))) return join(dir, name);
  }
  return null;
}

function quoteWin(arg: string): string {
  if (/^[A-Za-z0-9_\-./:=\\]+$/.test(arg)) return arg;
  return `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;
}

/**
 * Build a spawnable command. On Windows, npm shims are `.cmd` files that must be
 * run through cmd.exe (Node refuses to spawn them directly since CVE-2024-27980).
 * Arguments passed here are constants or user-configured paths, never remote input.
 */
export function resolveCommand(name: string, args: string[], env: NodeJS.ProcessEnv = process.env): ResolvedCommand | null {
  const path = which(name, env);
  if (!path) return null;
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(path)) {
    const line = [quoteWin(path), ...args.map(quoteWin)].join(' ');
    return { command: env.ComSpec ?? 'cmd.exe', args: ['/d', '/s', '/c', `"${line}"`], path };
  }
  return { command: path, args, path };
}

export interface RunResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export interface RunOptions {
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  timeoutMs: number;
  input?: string;
  maxOutputBytes?: number;
}

/** Kill a child and (on Windows) its process tree. */
export function killTree(child: ChildProcess): void {
  if (child.exitCode !== null || child.killed) return;
  if (process.platform === 'win32' && child.pid) {
    try {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      return;
    } catch {
      /* fall through */
    }
  }
  child.kill('SIGTERM');
  setTimeout(() => {
    if (child.exitCode === null) child.kill('SIGKILL');
  }, 2000).unref();
}

export function spawnResolved(cmd: ResolvedCommand, opts: Omit<SpawnOptions, 'stdio'> & { stdio?: SpawnOptions['stdio'] }): ChildProcess {
  return spawn(cmd.command, cmd.args, {
    windowsHide: true,
    windowsVerbatimArguments: process.platform === 'win32' && cmd.command.toLowerCase().endsWith('cmd.exe'),
    ...opts,
  });
}

/** Run a command to completion with a hard timeout and an output cap. */
export function runCommand(cmd: ResolvedCommand, opts: RunOptions): Promise<RunResult> {
  const max = opts.maxOutputBytes ?? 4 * 1024 * 1024;
  return new Promise((resolvePromise) => {
    const child = spawnResolved(cmd, { env: opts.env, cwd: opts.cwd, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    const finish = (code: number | null, signal: NodeJS.Signals | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolvePromise({ code, signal, stdout, stderr, timedOut });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
      setTimeout(() => finish(null, 'SIGKILL'), 3000).unref();
    }, opts.timeoutMs);
    child.stdout?.on('data', (d: Buffer) => {
      if (stdout.length < max) stdout += d.toString('utf8');
      else killTree(child);
    });
    child.stderr?.on('data', (d: Buffer) => {
      if (stderr.length < 64 * 1024) stderr += d.toString('utf8');
    });
    child.on('error', (err) => {
      stderr += String(err);
      finish(-1, null);
    });
    child.on('close', (code, signal) => finish(code, signal));
    if (opts.input !== undefined) child.stdin?.end(opts.input);
    else child.stdin?.end();
  });
}

export function fileExists(p: string): boolean {
  return existsSync(p);
}
