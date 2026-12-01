'use client';

import Link from 'next/link';
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { buildWidgetPayload, type AccountCategory, type AccountInput, type DeviceInput, type WidgetAccount, type WidgetPool } from '@aiusage/core/view';
import { formatAgoJa, formatClock, formatDurationJa } from '@aiusage/core/format';
import { usageUrlFor } from '@aiusage/core/providers';
import type { Thresholds } from '@aiusage/core/quota';
import { api, useMounted, useTick } from '@/lib/client';
import { ClockView } from './Dial';
import { PoolDetail, Segments, shortValue } from './Meter';
import { TopBar } from './TopBar';

export interface LatestData {
  generatedAt: string;
  settings: { thresholds: Thresholds; staleAfterMinutes: number; emailDisplay: string; retentionDays: number };
  accounts: Array<AccountInput & { displayName?: string | null }>;
  devices: DeviceInput[];
}

type View = 'list' | 'clock';
const CACHE_KEY = 'aiu-last-latest';
const PREFS_KEY = 'aiu-dashboard-prefs-v2';

interface Prefs {
  view: View;
  showHidden: boolean;
}
const DEFAULT_PREFS: Prefs = { view: 'list', showHidden: false };

function loadPrefs(): Prefs {
  try {
    const p = { ...DEFAULT_PREFS, ...JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}') } as Prefs;
    return { view: p.view === 'clock' ? 'clock' : 'list', showHidden: !!p.showHidden };
  } catch {
    return DEFAULT_PREFS;
  }
}

const CATEGORY_TEXT: Record<AccountCategory, string> = { available: '使える', waiting: '回復待ち', unavailable: '取得できない' };
const GROUP_TEXT: Record<AccountCategory, string> = {
  available: '使える — 残りが多い順',
  waiting: '回復待ち — 回復が近い順',
  unavailable: '取得できない',
};
const SLOT_TEXT = { short: '5時間枠', weekly: '週間枠' } as const;
const DEVICE_TEXT: Record<string, string> = { online: '', late: '（遅延）', offline: '（オフライン）', stopped: '（停止）', never: '（未同期）' };

const poolOf = (a: WidgetAccount, key: string | null) => (key ? a.pools.find((p) => p.key === key) ?? null : null);
const pct = (v: number | null) => (v === null ? '—' : String(Math.round(v)));

/** Value + 20-segment meter for one column. */
function MeterCell({ pool, waitingOn }: { pool: WidgetPool | null; waitingOn: boolean }) {
  if (!pool) return <span className="mt"><span className="v none n">—</span></span>;
  const v = pool.effectiveRemainingPercent;
  const crit = pool.level === 'critical' || waitingOn;
  return (
    <span className="mt">
      <span className={`v n${v === null ? ' none' : crit ? ' crit-t' : ''}`}>{pct(v)}</span>
      {v === null ? (
        <span className="note">{pool.freshness === 'reset_passed' ? 'リセット済み・更新待ち' : '不明'}</span>
      ) : (
        <Segments percent={v} level={pool.level} stale={pool.freshness === 'stale'} label={`${pool.name} 残り`} />
      )}
    </span>
  );
}

function Lead({ a, clock }: { a: WidgetAccount; clock: (iso: string | null) => string }) {
  if (a.category === 'unavailable') return <span className="lead none n">—</span>;
  if (a.category === 'waiting' && a.nextReset) {
    return (
      <span className="lead t n" aria-label={`${clock(a.nextReset.resetsAt)} に回復`}>
        {clock(a.nextReset.resetsAt)}
      </span>
    );
  }
  if (a.usablePercent !== null) {
    return (
      <span className={`lead n${a.category === 'waiting' ? ' crit-t' : ''}`}>
        {Math.round(a.usablePercent)}
        <small>%</small>
      </span>
    );
  }
  if (a.pools.some((p) => p.level === 'unlimited')) return <span className="lead n">∞</span>;
  return <span className="lead none n">—</span>;
}

function subLine(a: WidgetAccount, now: Date): React.ReactNode {
  const parts: React.ReactNode[] = [a.serviceName];
  if (a.plan) parts.push(a.plan);
  if (a.status !== 'ok' && a.category !== 'unavailable') parts.push(<span className="warn-t">{a.statusText}</span>);
  if (a.stale && a.lastObservedAt) parts.push(<span className="stale-tag">{formatAgoJa(a.lastObservedAt, now)}の値</span>);
  return parts.map((p, i) => (
    <Fragment key={i}>
      {i ? '・' : ''}
      {p}
    </Fragment>
  ));
}

function Others({ a }: { a: WidgetAccount }) {
  const others = a.pools.filter((p) => p.slot === 'other');
  const lines: React.ReactNode[] = others.slice(0, 2).map((p) => (
    <div key={p.key}>
      <span title={p.label}>{p.name}</span>
      <b className={`n${p.level === 'critical' ? ' crit-t' : ''}`}>{shortValue(p)}</b>
    </div>
  ));
  const limited = others.find((p) => p.limitedBy);
  if (limited) lines.push(<div key="lim"><span>{limited.limitedBy}が上限</span></div>);
  if (others.length > 2) lines.push(<div key="more"><span>ほか {others.length - 2} 件</span></div>);
  return <span className="ex">{lines}</span>;
}

function NextCell({ a, clock }: { a: WidgetAccount; clock: (iso: string | null) => string }) {
  const r = a.nextReset;
  if (!r) return <span className="nx" />;
  const where = r.slot === 'short' || r.slot === 'weekly' ? SLOT_TEXT[r.slot] : a.pools.find((p) => p.key === r.key)?.name ?? '';
  return (
    <span className="nx">
      <b className="n">{a.category === 'waiting' ? `あと${formatDurationJa(r.resetInSeconds)}` : clock(r.resetsAt)}</b>
      {where}
    </span>
  );
}

function Mini({ a }: { a: WidgetAccount }) {
  const rows = (['short', 'weekly'] as const)
    .map((s) => ({ s, p: poolOf(a, a.slots[s]) }))
    .filter((x): x is { s: 'short' | 'weekly'; p: WidgetPool } => !!x.p);
  if (!rows.length) {
    const o = a.pools[0];
    return o ? <span className="mini"><span>{o.name}</span><span /><span className="v n">{shortValue(o)}</span></span> : null;
  }
  return (
    <span className="mini">
      {rows.map(({ s, p }) => (
        <Fragment key={s}>
          <span>{s === 'short' ? '5時間' : '週間'}</span>
          <Segments percent={p.effectiveRemainingPercent} level={p.level} small stale={p.freshness === 'stale'} label={`${p.name} 残り`} />
          <span className={`v n${p.level === 'critical' ? ' crit-t' : ''}`}>{pct(p.effectiveRemainingPercent)}</span>
        </Fragment>
      ))}
    </span>
  );
}

function AccountRow({
  a,
  now,
  clock,
  open,
  focused,
  onToggle,
  onFocus,
  onFavorite,
}: {
  a: WidgetAccount;
  now: Date;
  clock: (iso: string | null) => string;
  open: boolean;
  focused: boolean;
  onToggle: () => void;
  onFocus: () => void;
  onFavorite: () => void;
}) {
  const usage = usageUrlFor(a.provider, a.service);
  const short = poolOf(a, a.slots.short);
  const weekly = poolOf(a, a.slots.weekly);
  return (
    <div className={`acct${focused ? ' focused' : ''}`} data-account={a.id}>
      <div
        className="arow"
        role="button"
        tabIndex={0}
        aria-expanded={open}
        aria-label={`${a.label}（${a.serviceName}）`}
        onClick={onToggle}
        onFocus={onFocus}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onToggle();
          }
        }}
      >
        <Lead a={a} clock={clock} />
        <span className="who">
          <b>
            {a.favorite ? <span className="star-mark" aria-label="お気に入り">★</span> : null}
            {a.label}
          </b>
          <span>{subLine(a, now)}</span>
        </span>
        {a.category === 'unavailable' ? (
          <span className="why">
            {a.status === 'ok' ? 'まだ使用量が届いていません' : a.statusText}
            {a.errorMessage ? `：${a.errorMessage}` : ''}
          </span>
        ) : (
          <>
            <MeterCell pool={short} waitingOn={a.category === 'waiting' && a.bindingKey === short?.key} />
            <MeterCell pool={weekly} waitingOn={a.category === 'waiting' && a.bindingKey === weekly?.key} />
            <Others a={a} />
            <NextCell a={a} clock={clock} />
            <Mini a={a} />
          </>
        )}
      </div>
      {open && (
        <div className="detail">
          <div>{a.pools.length ? a.pools.map((p) => <PoolDetail key={p.key} p={p} now={now} clock={clock} />) : <p className="muted">このアカウントの使用量は取得できていません。</p>}</div>
          <div className="dside">
            <div className="row">
              <button type="button" className="fav" aria-pressed={a.favorite} onClick={onFavorite}>
                {a.favorite ? '★ お気に入り' : '☆ お気に入りに追加'}
              </button>
            </div>
            <Link href={`/accounts/${a.id}`}>詳細と履歴 →</Link>
            {usage ? (
              <a href={usage} target="_blank" rel="noopener noreferrer">
                公式の使用量ページ ↗
              </a>
            ) : null}
            {a.emailMasked ? <span>{a.emailMasked}</span> : null}
            {a.deviceNames.length ? <span>取得元: {a.deviceNames.join('、')}</span> : null}
            {a.checkedAt ? <span>確認: {formatAgoJa(a.checkedAt, now)}</span> : null}
          </div>
        </div>
      )}
    </div>
  );
}

export function Dashboard({ initial }: { initial: LatestData }) {
  const [data, setData] = useState<LatestData>(initial);
  const [prefs, setPrefs] = useState<Prefs>(DEFAULT_PREFS);
  const [filter, setFilter] = useState<AccountCategory | null>(null);
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [focusId, setFocusId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [offline, setOffline] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const now = useTick(30_000, initial.generatedAt);
  const mounted = useMounted();
  const loaded = useRef(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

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
      setError(e instanceof Error ? e.message : '更新に失敗しました');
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

  const nowDate = useMemo(() => new Date(now), [now]);
  // Clock times depend on the viewer's time zone, so they are rendered after hydration only.
  const clock = useCallback((iso: string | null) => (mounted && iso ? formatClock(iso, nowDate) : '—'), [mounted, nowDate]);

  const payload = useMemo(
    () =>
      buildWidgetPayload(data.accounts, data.devices, {
        now: nowDate,
        thresholds: data.settings.thresholds,
        staleAfterSeconds: data.settings.staleAfterMinutes * 60,
        sort: 'board',
        includeHidden: prefs.showHidden,
      }),
    [data, nowDate, prefs.showHidden],
  );

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return payload.accounts.filter(
      (a) =>
        (!filter || a.category === filter) &&
        (!q || [a.label, a.providerName, a.serviceName, a.plan ?? '', a.emailMasked ?? ''].some((s) => s.toLowerCase().includes(q))),
    );
  }, [payload.accounts, filter, query]);

  const hiddenCount = data.accounts.filter((a) => a.hidden).length;
  const lastSync = data.devices.reduce<string | null>((m, d) => (d.lastSeenAt && (!m || d.lastSeenAt > m) ? d.lastSeenAt : m), null);

  const toggleFavorite = async (a: WidgetAccount) => {
    setData((d) => ({ ...d, accounts: d.accounts.map((x) => (x.id === a.id ? { ...x, favorite: !a.favorite } : x)) }));
    try {
      await api(`/accounts/${a.id}`, { method: 'PATCH', body: { favorite: !a.favorite } });
    } catch (e) {
      setError(e instanceof Error ? e.message : '更新に失敗しました');
      void refresh();
    }
  };
  const toggleOpen = (id: string) =>
    setOpen((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  // Keyboard: / search, R refresh, T clock, ↑↓ (or j/k) move, Enter open, Esc close.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      const typing = !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
      if (typing) {
        if (e.key === 'Escape' && t === searchRef.current) {
          setQuery('');
          searchRef.current?.blur();
        }
        return;
      }
      const rows = Array.from(listRef.current?.querySelectorAll<HTMLElement>('.arow') ?? []);
      const idx = rows.findIndex((r) => r === document.activeElement);
      if (e.key === '/') {
        e.preventDefault();
        searchRef.current?.focus();
      } else if (e.key === 'r' || e.key === 'R') {
        e.preventDefault();
        void refresh();
      } else if (e.key === 't' || e.key === 'T') {
        e.preventDefault();
        setPrefs((p) => ({ ...p, view: p.view === 'clock' ? 'list' : 'clock' }));
      } else if (e.key === 'ArrowDown' || e.key === 'j') {
        if (!rows.length) return;
        e.preventDefault();
        rows[Math.min(rows.length - 1, idx + 1)]?.focus();
      } else if (e.key === 'ArrowUp' || e.key === 'k') {
        if (!rows.length) return;
        e.preventDefault();
        rows[Math.max(0, idx === -1 ? 0 : idx - 1)]?.focus();
      } else if (e.key === 'Escape') {
        setOpen(new Set());
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [refresh]);

  const counts = payload.summary;
  const groups = (['available', 'waiting', 'unavailable'] as const)
    .map((c) => ({ c, accounts: visible.filter((a) => a.category === c) }))
    .filter((g) => g.accounts.length);

  const syncLine = (
    <span className="sync-line" aria-live="polite">
      {lastSync ? (
        <>
          <span className="n">{mounted ? formatClock(lastSync, nowDate) : '—'}</span> に同期
          {payload.devices.length ? ' — ' : ''}
          {payload.devices.map((d, i) => (
            <Fragment key={d.id}>
              {i ? '、' : ''}
              {d.name} {formatAgoJa(d.lastSeenAt, nowDate)}
              {DEVICE_TEXT[d.state]}
            </Fragment>
          ))}
        </>
      ) : (
        '未同期'
      )}
    </span>
  );

  return (
    <>
      <TopBar>{syncLine}</TopBar>
      <main className="shell">
        <h1 className="sr-only">AI Usage ダッシュボード</h1>
        <div className="tabs">
          {(['available', 'waiting', 'unavailable'] as const).map((c) => (
            <button
              key={c}
              type="button"
              className={`tab ${c}${counts[c] === 0 ? ' zero' : ''}`}
              aria-pressed={filter === c}
              onClick={() => setFilter(filter === c ? null : c)}
              disabled={counts[c] === 0 && filter !== c}
            >
              <b className="n">{counts[c]}</b>
              {CATEGORY_TEXT[c]}
            </button>
          ))}
          <div className="tools">
            <span className="keys" aria-hidden="true">
              <span><kbd>/</kbd>検索</span>
              <span><kbd>R</kbd>更新</span>
              <span><kbd>↑↓</kbd>移動</span>
              <span><kbd>Enter</kbd>詳細</span>
              <span><kbd>T</kbd>時計</span>
            </span>
            <input ref={searchRef} className="search" type="search" placeholder="検索" aria-label="アカウントを検索" value={query} onChange={(e) => setQuery(e.target.value)} />
            <div className="seg-ctl" role="group" aria-label="表示">
              <button type="button" aria-pressed={prefs.view === 'list'} onClick={() => setPrefs({ ...prefs, view: 'list' })}>
                一覧
              </button>
              <button type="button" aria-pressed={prefs.view === 'clock'} onClick={() => setPrefs({ ...prefs, view: 'clock' })}>
                時計
              </button>
            </div>
            <button className="linkbtn" type="button" onClick={() => void refresh()} disabled={loading}>
              {loading ? '更新中…' : '更新'}
            </button>
          </div>
        </div>

        {offline && (
          <div className="alert alert-warn" role="status">
            オフラインです。{mounted ? new Date(offline).toLocaleString('ja-JP') : ''} 時点の保存データを表示しています。
          </div>
        )}
        {error && !offline && (
          <div className="alert alert-error" role="alert">
            {error}
          </div>
        )}

        {payload.accounts.length === 0 ? (
          <div className="empty">
            <strong>まだ使用量データがありません</strong>
            PC にコレクターを入れて、<Link href="/devices">デバイス</Link>から連携してください。
          </div>
        ) : prefs.view === 'clock' && mounted ? (
          <ClockView accounts={visible} now={now} />
        ) : (
          <div ref={listRef}>
            <div className="cols" aria-hidden="true">
              <span>使える量</span>
              <span>アカウント</span>
              <span>5時間枠</span>
              <span>週間枠</span>
              <span>その他</span>
              <span>次の回復</span>
            </div>
            {groups.length === 0 && <div className="empty">該当するアカウントはありません。</div>}
            {groups.map((g) => (
              <section key={g.c} aria-label={CATEGORY_TEXT[g.c]}>
                <h2 className="grp">{GROUP_TEXT[g.c]}</h2>
                {g.accounts.map((a) => (
                  <AccountRow
                    key={a.id}
                    a={a}
                    now={nowDate}
                    clock={clock}
                    open={open.has(a.id)}
                    focused={focusId === a.id}
                    onToggle={() => toggleOpen(a.id)}
                    onFocus={() => setFocusId(a.id)}
                    onFavorite={() => void toggleFavorite(a)}
                  />
                ))}
              </section>
            ))}
          </div>
        )}

        <div className="list-foot">
          <span>
            使える量 = 5時間枠と週間枠のうち少ない方。{payload.thresholds.warn}% 未満は回復待ち。
          </span>
          {hiddenCount > 0 && (
            <label className="check">
              <input type="checkbox" checked={prefs.showHidden} onChange={(e) => setPrefs({ ...prefs, showHidden: e.target.checked })} />
              非表示のアカウントも表示（{hiddenCount}）
            </label>
          )}
        </div>
      </main>
    </>
  );
}
