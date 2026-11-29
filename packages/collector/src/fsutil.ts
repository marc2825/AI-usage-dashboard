import { mkdirSync, readFileSync, renameSync, writeFileSync, existsSync, chmodSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomBytes } from 'node:crypto';

/** Atomic write (tmp + rename). `secret` restricts permissions to the owner (POSIX). */
export function writeFileAtomic(path: string, data: string, opts: { secret?: boolean } = {}): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  writeFileSync(tmp, data, { encoding: 'utf8', mode: opts.secret ? 0o600 : 0o644 });
  try {
    renameSync(tmp, path);
  } catch (err) {
    // Windows can fail to rename over a file held open by another reader; retry by removing first.
    if (existsSync(path)) {
      rmSync(path, { force: true });
      renameSync(tmp, path);
    } else {
      throw err;
    }
  }
  if (opts.secret && process.platform !== 'win32') {
    try {
      chmodSync(path, 0o600);
    } catch {
      /* best effort */
    }
  }
}

export function readJsonFile<T>(path: string): T | null {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T;
  } catch {
    return null;
  }
}

export function writeJsonFile(path: string, value: unknown, opts: { secret?: boolean } = {}): void {
  writeFileAtomic(path, `${JSON.stringify(value, null, 2)}\n`, opts);
}
