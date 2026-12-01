/**
 * Local read-only API for the desktop widget (local-only mode, no cloud needed).
 * Binds to loopback, requires the local bearer token, rejects browser cross-origin
 * requests and DNS-rebinding Host headers. No CORS headers are emitted.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import type { SortMode } from '@aiusage/core';
import type { CollectorConfig } from './config.js';
import { localWidgetPayload } from './localview.js';
import type { Logger } from './log.js';
import { VERSION, type Paths } from './paths.js';
import { loadStore } from './store.js';

export interface LocalServerOptions {
  paths: Paths;
  getConfig: () => CollectorConfig;
  token: string;
  host: string;
  port: number;
  log: Logger;
  onRefresh?: () => void;
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function send(res: ServerResponse, status: number, body: unknown) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  res.end(data);
}

export function isAllowedHost(hostHeader: string | undefined, port: number): boolean {
  if (!hostHeader) return false;
  const allowed = [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`];
  return allowed.includes(hostHeader.toLowerCase());
}

export function handleLocalRequest(req: IncomingMessage, res: ServerResponse, o: LocalServerOptions) {
  if (!isAllowedHost(req.headers.host, req.socket.localPort ?? o.port)) return send(res, 421, { error: 'host not allowed' });
  const origin = req.headers.origin;
  if (origin && !/^(tauri:\/\/localhost|https?:\/\/tauri\.localhost)$/i.test(origin)) return send(res, 403, { error: 'cross-origin requests are not allowed' });
  const url = new URL(req.url ?? '/', `http://${req.headers.host}`);
  if (url.pathname === '/api/v1/health') return send(res, 200, { ok: true, version: VERSION });
  const auth = req.headers.authorization ?? '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  if (!token || !safeEqual(token, o.token)) return send(res, 401, { error: 'unauthorized' });
  if (req.method === 'GET' && url.pathname === '/api/v1/widget') {
    const sort = (url.searchParams.get('sort') ?? 'priority') as SortMode;
    const limit = Number(url.searchParams.get('limit') ?? 0) || undefined;
    const payload = localWidgetPayload(o.getConfig(), loadStore(o.paths), {
      sort: ['board', 'priority', 'remaining', 'reset'].includes(sort) ? sort : 'priority',
      limit,
    });
    return send(res, 200, payload);
  }
  if (req.method === 'POST' && url.pathname === '/api/v1/refresh') {
    o.onRefresh?.();
    return send(res, 202, { ok: true });
  }
  return send(res, 404, { error: 'not found' });
}

export function startLocalServer(o: LocalServerOptions): Promise<Server> {
  if (!['127.0.0.1', 'localhost', '::1'].includes(o.host)) o.log.warn('local server bound to a non-loopback address', { host: o.host });
  const server = createServer((req, res) => {
    try {
      handleLocalRequest(req, res, o);
    } catch (err) {
      o.log.error('local server error', { err: String(err) });
      send(res, 500, { error: 'internal error' });
    }
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(o.port, o.host, () => {
      o.log.info('local server listening', { host: o.host, port: o.port });
      resolve(server);
    });
  });
}
