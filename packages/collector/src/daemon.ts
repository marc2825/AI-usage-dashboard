/**
 * Background loop: schedules adapters with per-account intervals and backoff,
 * syncs to the cloud, detects sleep/resume and unclean restarts.
 */
import { existsSync, readFileSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import { collectAll, type CollectDeps } from './collect.js';
import { ensureLocalServerToken, loadConfig, type CollectorConfig } from './config.js';
import { writeFileAtomic } from './fsutil.js';
import type { Logger } from './log.js';
import type { Paths } from './paths.js';
import { startLocalServer } from './server.js';
import { readOutbox, updateStore } from './store.js';
import { syncNow } from './sync.js';

const TICK_MS = 15_000;

export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: any) {
    return err?.code === 'EPERM';
  }
}

export function readLockPid(paths: Paths): number | null {
  try {
    const pid = Number(readFileSync(paths.lockFile, 'utf8').trim());
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

export function daemonRunning(paths: Paths): number | null {
  const pid = readLockPid(paths);
  return pid && pid !== process.pid && isProcessAlive(pid) ? pid : null;
}

export interface DaemonOptions {
  paths: Paths;
  log: Logger;
  serve?: boolean;
  once?: boolean;
  fetch?: typeof fetch;
}

export async function runDaemon(o: DaemonOptions): Promise<void> {
  const { paths, log } = o;
  const other = daemonRunning(paths);
  if (other) throw new Error(`collector daemon already running (pid ${other})`);
  writeFileAtomic(paths.lockFile, String(process.pid));

  let config: CollectorConfig = loadConfig(paths);
  const now = () => new Date();

  // Unclean previous exit?
  updateStore(paths, (s) => {
    if (s.daemon?.running && s.daemon.pid !== process.pid) {
      s.pendingLifecycle = 'restarted_after_crash';
      log.warn('previous collector did not shut down cleanly', { pid: s.daemon.pid });
    }
    s.daemon = { running: true, pid: process.pid, startedAt: now().toISOString(), lastTickAt: now().toISOString() };
  });

  let server: Server | null = null;
  let wake: (() => void) | null = null;
  let forceNext = true;
  if (o.serve || config.server.enabled) {
    server = await startLocalServer({
      paths,
      getConfig: () => config,
      token: ensureLocalServerToken(paths),
      host: config.server.host,
      port: config.server.port,
      log: log.child('server'),
      onRefresh: () => {
        forceNext = true;
        wake?.();
      },
    });
  }

  let stopping = false;
  const stop = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    log.info('stopping', { signal });
    wake?.();
  };
  process.on('SIGINT', () => void stop('SIGINT'));
  process.on('SIGTERM', () => void stop('SIGTERM'));
  process.on('SIGHUP', () => void stop('SIGHUP'));

  let lastTick = Date.now();
  try {
    while (!stopping) {
      const t = Date.now();
      const gap = t - lastTick;
      lastTick = t;
      if (gap > TICK_MS * 4 + 60_000) {
        // The machine was asleep/hibernated (or the process was suspended).
        log.info('resumed after gap', { seconds: Math.round(gap / 1000) });
        updateStore(paths, (s) => {
          s.pendingLifecycle = s.pendingLifecycle === 'restarted_after_crash' ? s.pendingLifecycle : 'resumed';
          s.resumedAfterSeconds = Math.round(gap / 1000);
        });
        forceNext = true;
      }
      try {
        config = loadConfig(paths); // pick up config edits without restart
      } catch (err) {
        log.error('config reload failed; keeping previous config', { err: String(err) });
      }
      const deps: CollectDeps = { paths, config, log, ...(o.fetch ? { fetch: o.fetch } : {}) };
      const force = forceNext;
      forceNext = false;
      try {
        await collectAll(deps, { dueOnly: !force, force });
      } catch (err) {
        log.error('collect cycle failed', { err: String(err) });
      }
      let store!: ReturnType<typeof updateStore>;
      updateStore(paths, (s) => {
        if (s.daemon) s.daemon.lastTickAt = new Date().toISOString();
        store = s;
      });
      const heartbeatDue =
        !store.sync?.lastHeartbeatAt || Date.now() - new Date(store.sync.lastHeartbeatAt).getTime() >= config.heartbeatSeconds * 1000;
      if (config.cloud && (readOutbox(paths).length > 0 || heartbeatDue || store.pendingLifecycle)) {
        await syncNow({ paths, config, log, ...(o.fetch ? { fetch: o.fetch } : {}) }, { force });
      }
      if (o.once) break;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, TICK_MS);
        wake = () => {
          clearTimeout(timer);
          resolve();
        };
      });
      wake = null;
    }
  } finally {
    if (config.cloud && !o.once) {
      await syncNow({ paths, config, log, ...(o.fetch ? { fetch: o.fetch } : {}) }, { force: true, lifecycle: 'stopping' }).catch(() => undefined);
    }
    updateStore(paths, (s) => {
      if (s.daemon) s.daemon.running = false;
    });
    server?.close();
    if (existsSync(paths.lockFile) && readLockPid(paths) === process.pid) rmSync(paths.lockFile, { force: true });
  }
}
