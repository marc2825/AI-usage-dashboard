import { appendFileSync, mkdirSync, statSync, renameSync } from 'node:fs';
import { dirname } from 'node:path';
import { redact, redactObject } from '@aiusage/core';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
const ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export interface Logger {
  debug(msg: string, meta?: Record<string, unknown>): void;
  info(msg: string, meta?: Record<string, unknown>): void;
  warn(msg: string, meta?: Record<string, unknown>): void;
  error(msg: string, meta?: Record<string, unknown>): void;
  child(scope: string): Logger;
}

const MAX_LOG_BYTES = 2 * 1024 * 1024;

/** Logger that redacts secrets/PII and writes to stderr and/or a size-capped file. */
export function createLogger(opts: { level?: LogLevel; file?: string; stderr?: boolean; scope?: string } = {}): Logger {
  const level = opts.level ?? 'info';
  const write = (lvl: LogLevel, msg: string, meta?: Record<string, unknown>) => {
    if (ORDER[lvl] < ORDER[level]) return;
    const line = JSON.stringify({
      t: new Date().toISOString(),
      lvl,
      scope: opts.scope,
      msg: redact(msg),
      ...(meta ? { meta: redactObject(meta) } : {}),
    });
    if (opts.stderr) process.stderr.write(`${line}\n`);
    if (opts.file) {
      try {
        mkdirSync(dirname(opts.file), { recursive: true });
        try {
          if (statSync(opts.file).size > MAX_LOG_BYTES) renameSync(opts.file, `${opts.file}.1`);
        } catch {
          /* file may not exist yet */
        }
        appendFileSync(opts.file, `${line}\n`);
      } catch {
        /* logging must never crash the collector */
      }
    }
  };
  return {
    debug: (m, x) => write('debug', m, x),
    info: (m, x) => write('info', m, x),
    warn: (m, x) => write('warn', m, x),
    error: (m, x) => write('error', m, x),
    child: (scope) => createLogger({ ...opts, scope: opts.scope ? `${opts.scope}:${scope}` : scope }),
  };
}

export const nullLogger: Logger = {
  debug() {},
  info() {},
  warn() {},
  error() {},
  child() {
    return nullLogger;
  },
};
