'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { buildWidgetPayload, type AccountInput, type DeviceInput, type SortMode, type WidgetAccount, type WidgetPool } from '@aiusage/core/view';
import { formatAgo, formatDuration, formatPercent } from '@aiusage/core/format';
import { PROVIDERS, PROVIDER_ORDER, usageUrlFor } from '@aiusage/core/providers';
import type { Thresholds } from '@aiusage/core/quota';
import { api, useTick } from '@/lib/client';
import { LevelIcon, MiniMeter, PoolMeter } from './Meter';

export interface LatestData {
  generatedAt: string;
  settings: { thresholds: Thresholds; staleAfterMinutes: number; emailDisplay: string; retentionDays: number };
  accounts: Array<AccountInput & { displayName?: string | null }>;
  devices: DeviceInput[];
}

type View = 'accounts' | 'compact' | 'quotas';
const CACHE_KEY = 'aiu-last-latest';
const PREFS_KEY = 'aiu-dashboard-prefs';

interface Prefs {
  view: View;
  sort: SortMode;
  detail: boolean;
  showHidden: boolean;
  groupByProvider: boolean;
}
const DEFAULT_PREFS: Prefs = { view: 'accounts', sort: 'priority', detail: false, showHidden: false, groupByProvider: true };

function loadPrefs(): Prefs {
  try {
    return { ...DEFAULT_PREFS, ...JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}') };
  } catch {
    return DEFAULT_PREFS;
  }
}

function Seg<T extends string>({ value, options, onChange, label }: { value: T; options: Array<[T, string]>; onChange: (v: T) => void; label: string }) {
  return (
    <div className="seg" role="group" aria-label={label}>
      {options.map(([v, l]) => (
        <button key={v} type="button" aria-pressed={value === v} onClick={() => onChange(v)}>
          {l}
        </button>
      ))}
    </div>
  );
}

function StatusBadge({ a }: { a: WidgetAccount }) {
  if (a.status === 'ok') return null;
  const cls = a.status === 'auth_required' || a.status === 'error' ? 'badge badge-error' : 'badge badge-warn';
  return (
    <span className={cls} title={a.errorMessage ?? undefined}>
      {a.status === 'auth_required' ? '🔒 ' : '⚠ '}
      {a.statusText}
    </span>
  );
}

function AccountCard({
  a,
  now,
  detail,
  onFavorite,
  onMove,
}: {
  a: WidgetAccount;
  now: number;
  detail: boolean;
  onFavorite: (a: WidgetAccount) => void;
  onMove?: (a: WidgetAccount, dir: -1 | 1) => void;
}) {
  const usage = usageUrlFor(a.provider, a.service);
  return (
    <article className="card acct" aria-label={`${a.label} (${a.providerName})`}>
      <div className="acct-head">
        <div style={{ minWidth: 0 }}>
          <div className="acct-title">
            <Link href={`/accounts/${a.id}`}>{a.label}</Link>
            {a.plan ? <span className="muted" style={{ fontWeight: 400 }}> — {a.plan}</span> : null}
          </div>
          <div className="acct-meta">
            {a.service ? (PROVIDERS as Record<string, { services: Record<string, { name: string }> }>)[a.provider]?.services[a.service]?.name ?? a.service : a.providerName}
            {a.emailMasked ? ` · ${a.emailMasked}` : ''}
          </div>
        </div>
        <div className="acct-actions">
          <StatusBadge a={a} />
          {onMove && detail ? (
            <>
              <button className="btn btn-ghost btn-icon" type="button" aria-label="Move up" onClick={() => onMove(a, -1)}>
                ↑
              </button>
              <button className="btn btn-ghost btn-icon" type="button" aria-label="Move down" onClick={() => onMove(a, 1)}>
                ↓
              </button>
            </>
          ) : null}
          <button className="star" type="button" aria-pressed={a.favorite} aria-label={a.favorite ? 'Remove from favorites' : 'Add to favorites'} onClick={() => onFavorite(a)}>
            {a.favorite ? '★' : '☆'}
          </button>
        </div>
      </div>
      {a.pools.length ? (
        a.pools.map((p) => <PoolMeter key={p.key} pool={p} now={now} showSource={detail} />)
      ) : (
        <div className="muted" style={{ fontSize: 14 }}>
          Usage: unavailable{a.errorMessage ? ` — ${a.errorMessage}` : ''}
        </div>
      )}
      {(detail || a.status !== 'ok') && (
        <div className="acct-foot">
          {a.deviceNames.length ? <span>Devices: {a.deviceNames.join(', ')}</span> : null}
          {a.checkedAt ? <span>· checked {formatAgo(a.checkedAt, new Date(now))}</span> : null}
          {usage ? (
            <a href={usage} target="_blank" rel="noopener noreferrer" style={{ marginLeft: 'auto' }}>
              Official usage page ↗
            </a>
          ) : null}
        </div>
      )}
    </article>
  );
}

function CompactRow({ a, now }: { a: WidgetAccount; now: number }) {
  const pools = a.pools.slice(0, 2);
  return (
    <div className="card compact-row">
      <div className="compact-name">
        <Link href={`/accounts/${a.id}`} style={{ color: 'var(--text)' }}>
          {a.favorite ? '★ ' : ''}
          {a.label}
        </Link>
        {a.status !== 'ok' ? <span className="faint" style={{ fontWeight: 400 }}> · {a.statusText}</span> : null}
      </div>
      {pools.length ? pools.map((p) => <MiniMeter key={p.key} pool={p} now={now} />) : <span className="faint">Usage: unavailable</span>}
    </div>
  );
}

function QuotaTable({ accounts, now, sort }: { accounts: WidgetAccount[]; now: number; sort: SortMode }) {
  const rows: Array<{ a: WidgetAccount; p: WidgetPool }> = accounts.flatMap((a) => a.pools.map((p) => ({ a, p })));
  rows.sort((x, y) => {
    if (sort === 'reset') return (x.p.resetInSeconds ?? 9e15) - (y.p.resetInSeconds ?? 9e15);
    if (sort === 'remaining') return (x.p.remainingPercent ?? 1e9) - (y.p.remainingPercent ?? 1e9);
    return 0;
  });
  if (!rows.length) return <div className="empty">No quotas yet.</div>;
  return (
    <div className="card table-wrap">
      <table className="table">
        <thead>
          <tr>
            <th>Quota</th>
            <th>Account</th>
            <th>Remaining</th>
            <th>Resets</th>
            <th>Updated</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ a, p }) => (
            <tr key={`${a.id}:${p.key}`}>
              <td>
                {p.label}
                {p.parentKey ? <span className="faint"> (within {a.pools.find((x) => x.key === p.parentKey)?.label ?? p.parentKey})</span> : null}
              </td>
              <td>
                <Link href={`/accounts/${a.id}`}>{a.label}</Link> <span className="faint">{a.providerName}</span>
              </td>
              <td className="num">
                <span className="lvl">
                  <LevelIcon level={p.level} /> {p.remainingPercent === null ? p.levelText : formatPercent(p.remainingPercent)}
                </span>
              </td>
              <td className="num">{p.resetsAt ? formatDuration(Math.max(0, (new Date(p.resetsAt).getTime() - now) / 1000)) : p.resetText ?? '—'}</td>
              <td className="num">
                {p.freshness === 'stale' ? '⚠ ' : ''}
                {formatAgo(p.observedAt, new Date(now))}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Dashboard({ initial }: { initial: LatestData }) {
  const [data, setData] = useState<LatestData>(initial);
  const [prefs, setPrefs] = useState<Prefs>(DEFAULT_PREFS);
  const [loading, setLoading] = useState(false);
  const [offline, setOffline] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const now = useTick(30_000);
  const loaded = useRef(false);

  useEffect(() => {
    setPrefs(loadPrefs());
    loaded.current = true;
  }, []);
  useEffect(() => {
    if (!loaded.current) return;
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    } catch {
      /* storage may be unavailable */
    }
  }, [prefs]);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const d = await api<LatestData>('/usage/latest');
      setData(d);
      setOffline(null);
      try {
        localStorage.setItem(CACHE_KEY, JSON.stringify(d));
      } catch {
        /* ignore */
      }
    } catch (e) {
      if (e instanceof Error && 'status' in e && (e as { status: number }).status === 401) {
        window.location.href = '/login';
        return;
      }
      try {
        const cached = JSON.parse(localStorage.getItem(CACHE_KEY) ?? 'null') as LatestData | null;
        if (cached) {
          setData(cached);
          setOffline(cached.generatedAt);
        }
      } catch {
        /* ignore */
      }
      setError(e instanceof Error ? e.message : 'refresh failed');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify(initial));
    } catch {
      /* ignore */
    }
    const id = setInterval(() => {
      if (document.visibilityState === 'visible') void refresh();
    }, 60_000);
    const onVis = () => document.visibilityState === 'visible' && void refresh();
    document.addEventListener('visibilitychange', onVis);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [initial, refresh]);

  const payload = useMemo(
    () =>
      buildWidgetPayload(data.accounts, data.devices, {
        now: new Date(now),
        thresholds: data.settings.thresholds,
        staleAfterSeconds: data.settings.staleAfterMinutes * 60,
        sort: prefs.sort,
        includeHidden: prefs.showHidden,
      }),
    [data, now, prefs.sort, prefs.showHidden],
  );

  const lastSync = data.devices.reduce<string | null>((m, d) => (d.lastSeenAt && (!m || d.lastSeenAt > m) ? d.lastSeenAt : m), null);
  const hiddenCount = data.accounts.filter((a) => a.hidden).length;

  const toggleFavorite = async (a: WidgetAccount) => {
    setData((d) => ({ ...d, accounts: d.accounts.map((x) => (x.id === a.id ? { ...x, favorite: !a.favorite } : x)) }));
    try {
      await api(`/accounts/${a.id}`, { method: 'PATCH', body: { favorite: !a.favorite } });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'update failed');
      void refresh();
    }
  };

  const move = async (a: WidgetAccount, dir: -1 | 1) => {
    const ids = payload.accounts.map((x) => x.id);
    const i = ids.indexOf(a.id);
    const j = i + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j]!, ids[i]!];
    setData((d) => ({ ...d, accounts: d.accounts.map((x) => ({ ...x, sortOrder: ids.indexOf(x.id) === -1 ? x.sortOrder : ids.indexOf(x.id) })) }));
    setPrefs((p) => ({ ...p, sort: 'priority' }));
    try {
      await api('/accounts/reorder', { method: 'POST', body: { ids } });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'reorder failed');
    }
  };

  const groups = useMemo(() => {
    if (!prefs.groupByProvider || prefs.sort !== 'priority') return [{ provider: null as string | null, accounts: payload.accounts }];
    const by = new Map<string, WidgetAccount[]>();
    for (const a of payload.accounts) by.set(a.provider, [...(by.get(a.provider) ?? []), a]);
    return [...by.entries()]
      .sort((x, y) => {
        const fx = x[1].some((a) => a.favorite) ? 0 : 1;
        const fy = y[1].some((a) => a.favorite) ? 0 : 1;
        return fx - fy || PROVIDER_ORDER.indexOf(x[0] as never) - PROVIDER_ORDER.indexOf(y[0] as never);
      })
      .map(([provider, accounts]) => ({ provider, accounts }));
  }, [payload.accounts, prefs.groupByProvider, prefs.sort]);

  return (
    <div>
      <div className="toolbar">
        <div className="status-strip" aria-live="polite">
          <span>
            Last synced: <strong className="num">{lastSync ? new Date(lastSync).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'never'}</strong>
            {lastSync ? <span className="faint"> ({formatAgo(lastSync, new Date(now))})</span> : null}
          </span>
          {payload.devices.map((d) => (
            <span key={d.id} className="dev" title={d.lastSeenAt ? `Last seen ${new Date(d.lastSeenAt).toLocaleString()}` : 'Never seen'}>
              <span className={`dot dot-${d.state}`} aria-hidden="true" />
              {d.name}
              <span className="faint">{d.state === 'online' ? 'online' : d.state === 'late' ? 'delayed' : d.state === 'stopped' ? 'stopped' : d.state === 'never' ? 'never synced' : 'offline'}</span>
            </span>
          ))}
        </div>
        <div className="spacer" />
        <button className="btn" type="button" onClick={() => void refresh()} disabled={loading} title="Reload the latest values synced by your collectors">
          {loading ? 'Refreshing…' : '↻ Refresh'}
        </button>
      </div>

      <div className="toolbar">
        <Seg<View> label="View" value={prefs.view} onChange={(view) => setPrefs({ ...prefs, view })} options={[['accounts', 'Accounts'], ['compact', 'Compact'], ['quotas', 'Quotas']]} />
        <label className="row" style={{ fontSize: 13 }}>
          <span className="muted">Sort</span>
          <select className="input" style={{ width: 'auto', minHeight: 34 }} value={prefs.sort} onChange={(e) => setPrefs({ ...prefs, sort: e.target.value as SortMode })}>
            <option value="priority">Favorites & order</option>
            <option value="remaining">Lowest remaining</option>
            <option value="reset">Soonest reset</option>
          </select>
        </label>
        {prefs.view === 'accounts' && (
          <label className="row" style={{ fontSize: 13 }}>
            <input type="checkbox" checked={prefs.detail} onChange={(e) => setPrefs({ ...prefs, detail: e.target.checked })} /> Details
          </label>
        )}
        <label className="row" style={{ fontSize: 13 }}>
          <input type="checkbox" checked={prefs.groupByProvider} onChange={(e) => setPrefs({ ...prefs, groupByProvider: e.target.checked })} /> Group by service
        </label>
        {hiddenCount > 0 && (
          <label className="row" style={{ fontSize: 13 }}>
            <input type="checkbox" checked={prefs.showHidden} onChange={(e) => setPrefs({ ...prefs, showHidden: e.target.checked })} /> Show hidden ({hiddenCount})
          </label>
        )}
      </div>

      {offline && (
        <div className="alert alert-warn" role="status">
          Offline — showing data cached at {new Date(offline).toLocaleString()}. Values may be out of date.
        </div>
      )}
      {error && !offline && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}
      {payload.summary.attention > 0 && (
        <div className="alert alert-warn" role="status">
          {payload.summary.attention} account(s) need attention (low remaining, sign-in required or errors).
        </div>
      )}

      {payload.accounts.length === 0 ? (
        <div className="card empty">
          <p style={{ fontSize: 16, color: 'var(--text)' }}>No usage data yet.</p>
          <p>
            Install the collector on a PC and link it from <Link href="/devices">Devices</Link>.
          </p>
        </div>
      ) : prefs.view === 'quotas' ? (
        <QuotaTable accounts={payload.accounts} now={now} sort={prefs.sort} />
      ) : (
        groups.map((g) => (
          <section key={g.provider ?? 'all'} className="provider-group" aria-label={g.provider ? PROVIDERS[g.provider as keyof typeof PROVIDERS]?.name ?? g.provider : 'Accounts'}>
            {g.provider && (
              <h2 className="provider-head">
                <span className="provider-swatch" style={{ background: PROVIDERS[g.provider as keyof typeof PROVIDERS]?.color ?? 'var(--unknown)' }} aria-hidden="true" />
                {PROVIDERS[g.provider as keyof typeof PROVIDERS]?.name ?? g.provider}
              </h2>
            )}
            {prefs.view === 'compact' ? (
              <div className="compact-list">
                {g.accounts.map((a) => (
                  <CompactRow key={a.id} a={a} now={now} />
                ))}
              </div>
            ) : (
              <div className="grid">
                {g.accounts.map((a) => (
                  <AccountCard key={a.id} a={a} now={now} detail={prefs.detail} onFavorite={toggleFavorite} onMove={prefs.sort === 'priority' ? move : undefined} />
                ))}
              </div>
            )}
          </section>
        ))
      )}
    </div>
  );
}
