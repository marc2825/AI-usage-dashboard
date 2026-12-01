'use client';
import { useEffect, useState } from 'react';

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

/** Same-origin JSON fetch for client components (session cookie is sent automatically). */
export async function api<T = any>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(`/api/v1${path}`, {
    method: init.method ?? 'GET',
    headers: init.body !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    credentials: 'same-origin',
    cache: 'no-store',
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) throw new ApiError(res.status, data?.error ?? `HTTP ${res.status}`);
  return data as T;
}

/**
 * Current time, refreshed every `ms`. Starts at `initial` (e.g. the server's
 * generatedAt) so server and client render the same markup, then switches to the
 * client clock after mount.
 */
export function useTick(ms: number, initial?: string | number): number {
  const [t, setT] = useState(() => (initial === undefined ? Date.now() : new Date(initial).getTime()));
  useEffect(() => {
    setT(Date.now());
    const id = setInterval(() => setT(Date.now()), ms);
    return () => clearInterval(id);
  }, [ms]);
  return t;
}

/** False during SSR and hydration; true afterwards. Gate time-zone dependent text on it. */
export function useMounted(): boolean {
  const [m, setM] = useState(false);
  useEffect(() => setM(true), []);
  return m;
}
