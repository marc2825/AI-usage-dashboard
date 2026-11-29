import type { ChildProcess } from 'node:child_process';
import { killTree } from './process.js';

export class RpcError extends Error {
  constructor(
    public readonly code: number,
    message: string,
    public readonly data?: unknown,
  ) {
    super(message);
    this.name = 'RpcError';
  }
}

export class RpcTimeoutError extends Error {
  constructor(public readonly method: string) {
    super(`timed out waiting for ${method}`);
    this.name = 'RpcTimeoutError';
  }
}

export class RpcClosedError extends Error {
  constructor(public readonly detail: string) {
    super(`process exited before replying (${detail})`);
    this.name = 'RpcClosedError';
  }
}

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
  method: string;
}

/**
 * Minimal newline-delimited JSON-RPC client over a child process' stdio.
 * Used for `codex app-server` (no "jsonrpc" field) and ACP agents such as
 * `grok agent stdio` (JSON-RPC 2.0).
 */
export class StdioRpcClient {
  private buf = '';
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private closed: string | null = null;
  private readonly maxLineBytes = 8 * 1024 * 1024;
  public readonly notifications: Array<{ method: string; params: unknown }> = [];
  public stderrTail = '';

  constructor(
    private readonly child: ChildProcess,
    private readonly opts: { jsonrpc2?: boolean } = {},
  ) {
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => this.onData(chunk));
    child.stderr?.on('data', (d: Buffer | string) => {
      this.stderrTail = (this.stderrTail + d.toString()).slice(-4000);
    });
    child.on('exit', (code, signal) => this.fail(`code=${code} signal=${signal}`));
    child.on('error', (err) => this.fail(String(err)));
    child.stdin?.on('error', () => {
      /* EPIPE when the child dies; handled via exit */
    });
  }

  private onData(chunk: string) {
    this.buf += chunk;
    if (this.buf.length > this.maxLineBytes) {
      this.fail('oversized message');
      killTree(this.child);
      return;
    }
    let i: number;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i).trim();
      this.buf = this.buf.slice(i + 1);
      if (!line) continue;
      let msg: any;
      try {
        msg = JSON.parse(line);
      } catch {
        continue; // ignore non-JSON log lines
      }
      if (msg && (typeof msg.id === 'number' || typeof msg.id === 'string') && ('result' in msg || 'error' in msg)) {
        const id = Number(msg.id);
        const p = this.pending.get(id);
        if (!p) continue;
        this.pending.delete(id);
        clearTimeout(p.timer);
        if (msg.error) p.reject(new RpcError(Number(msg.error.code ?? -1), String(msg.error.message ?? 'error'), msg.error.data));
        else p.resolve(msg.result);
      } else if (msg && typeof msg.method === 'string') {
        if (this.notifications.length < 200) this.notifications.push({ method: msg.method, params: msg.params });
      }
    }
  }

  private fail(detail: string) {
    if (this.closed) return;
    this.closed = detail;
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new RpcClosedError(detail));
    }
    this.pending.clear();
  }

  private write(obj: Record<string, unknown>) {
    if (this.opts.jsonrpc2) obj = { jsonrpc: '2.0', ...obj };
    this.child.stdin?.write(`${JSON.stringify(obj)}\n`);
  }

  request<T = unknown>(method: string, params: unknown, timeoutMs: number): Promise<T> {
    if (this.closed) return Promise.reject(new RpcClosedError(this.closed));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new RpcTimeoutError(method));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer, method });
      this.write({ id, method, params });
    });
  }

  notify(method: string, params?: unknown) {
    if (this.closed) return;
    this.write(params === undefined ? { method } : { method, params });
  }

  close() {
    try {
      this.child.stdin?.end();
    } catch {
      /* ignore */
    }
    const t = setTimeout(() => killTree(this.child), 1500);
    t.unref();
    this.child.once('exit', () => clearTimeout(t));
  }
}
