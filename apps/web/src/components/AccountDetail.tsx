'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { buildAccount, type AccountInput } from '@aiusage/core/view';
import { formatAgoJa, formatClock } from '@aiusage/core/format';
import { usageUrlFor } from '@aiusage/core/providers';
import type { Thresholds } from '@aiusage/core/quota';
import { api, useMounted, useTick } from '@/lib/client';
import { HistoryChart, type HistoryPoint } from './HistoryChart';
import { PoolDetail } from './Meter';

export interface Detail extends AccountInput {
  displayName: string | null;
  reportedLabel: string;
  fingerprintKind: string;
  subscription: { planName: string | null; priceAmount: string | null; currency: string | null; billingCycle: string | null; renewsAt: string | null; notes: string | null } | null;
  devices: Array<{ deviceId: string; deviceName: string; status: string; errorCode: string | null; errorMessage: string | null; checkedAt: string }>;
}

const DEVICE_STATUS: Record<string, string> = {
  ok: '正常',
  auth_required: '要サインイン',
  not_installed: 'CLI 未導入',
  no_data: 'データなし',
  error: 'エラー',
  unsupported: '非対応',
  disabled: '無効',
};

export function AccountDetailView({ account: initial, thresholds, staleAfterMinutes }: { account: Detail; thresholds: Thresholds; staleAfterMinutes: number }) {
  const [account, setAccount] = useState(initial);
  const [days, setDays] = useState(7);
  const [history, setHistory] = useState<Record<string, { points: HistoryPoint[]; unit: string; label: string }>>({});
  const [msg, setMsg] = useState<string | null>(null);
  const now = useTick(30_000);
  const mounted = useMounted();
  const nowDate = useMemo(() => new Date(now), [now]);
  const clock = useCallback((iso: string | null) => (mounted && iso ? formatClock(iso, nowDate) : '—'), [mounted, nowDate]);
  const view = useMemo(() => buildAccount(account, { now: nowDate, thresholds, staleAfterSeconds: staleAfterMinutes * 60 }), [account, nowDate, thresholds, staleAfterMinutes]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const out: typeof history = {};
      for (const p of account.pools) {
        try {
          const h = await api<{ pool: { unit: string; label: string }; points: HistoryPoint[] }>(`/usage/history?accountId=${account.id}&poolKey=${encodeURIComponent(p.key)}&days=${days}`);
          out[p.key] = { points: h.points, unit: h.pool.unit, label: h.pool.label };
        } catch {
          /* ignore single pool errors */
        }
      }
      if (!cancelled) setHistory(out);
    })();
    return () => {
      cancelled = true;
    };
  }, [account.id, account.pools, days]);

  const [form, setForm] = useState({
    displayName: initial.displayName ?? '',
    plan: initial.subscription?.planName ?? initial.plan ?? '',
    price: initial.subscription?.priceAmount ?? '',
    currency: initial.subscription?.currency ?? 'USD',
    cycle: initial.subscription?.billingCycle ?? 'monthly',
    renewsAt: initial.subscription?.renewsAt ?? '',
    notes: initial.subscription?.notes ?? '',
  });

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg(null);
    try {
      await api(`/accounts/${account.id}`, { method: 'PATCH', body: { displayName: form.displayName.trim() || null } });
      await api(`/accounts/${account.id}/subscription`, {
        method: 'PUT',
        body: {
          planName: form.plan.trim() || null,
          priceAmount: form.price === '' ? null : Number(form.price),
          currency: form.currency.trim() || null,
          billingCycle: form.cycle || null,
          renewsAt: form.renewsAt || null,
          notes: form.notes.trim() || null,
        },
      });
      setAccount({ ...account, label: form.displayName.trim() || account.reportedLabel, displayName: form.displayName.trim() || null, plan: form.plan.trim() || account.plan });
      setMsg('保存しました。');
    } catch (err) {
      setMsg(err instanceof Error ? err.message : '保存に失敗しました');
    }
  };

  const toggle = async (key: 'favorite' | 'hidden') => {
    const value = !account[key];
    setAccount({ ...account, [key]: value });
    await api(`/accounts/${account.id}`, { method: 'PATCH', body: { [key]: value } }).catch((e) => setMsg(String(e.message ?? e)));
  };

  const remove = async () => {
    if (!confirm('このアカウントと履歴をダッシュボードから削除しますか？ まだ報告しているコレクターがあれば再作成されます。')) return;
    await api(`/accounts/${account.id}`, { method: 'DELETE' });
    window.location.href = '/';
  };

  const usage = usageUrlFor(account.provider, account.service);
  return (
    <div>
      <p className="page-sub">
        {view.serviceName}
        {view.plan ? `・${view.plan}` : ''}・{view.providerName}・{view.statusText}・{account.fingerprintKind === 'provider' ? '複数 PC の報告を統合' : 'この PC だけの識別'}
        {usage && (
          <>
            {'　'}
            <a href={usage} target="_blank" rel="noopener noreferrer">
              公式の使用量ページ ↗
            </a>
          </>
        )}
      </p>

      <section className="section" aria-labelledby="cur-h">
        <h2 id="cur-h">現在の使用量</h2>
        {view.pools.length ? view.pools.map((p) => <PoolDetail key={p.key} p={p} now={nowDate} clock={clock} />) : <p className="muted">使用量は取得できていません{view.errorMessage ? `：${view.errorMessage}` : '。'}</p>}
      </section>

      <section className="section" aria-labelledby="hist-h">
        <div className="section-head">
          <h2 id="hist-h">履歴</h2>
          <div className="seg-ctl" role="group" aria-label="期間">
            {[1, 7, 30].map((d) => (
              <button key={d} type="button" aria-pressed={days === d} onClick={() => setDays(d)}>
                {d === 1 ? '24時間' : `${d}日`}
              </button>
            ))}
          </div>
        </div>
        <div style={{ display: 'grid', gap: 24 }}>
          {view.pools.map((p) => (
            <HistoryChart key={p.key} title={p.name} points={history[p.key]?.points ?? []} unit={history[p.key]?.unit ?? p.unit} />
          ))}
        </div>
      </section>

      <section className="section" aria-labelledby="dev-h">
        <h2 id="dev-h">報告している PC</h2>
        {account.devices.length ? (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>PC</th>
                  <th>状態</th>
                  <th>確認</th>
                </tr>
              </thead>
              <tbody>
                {account.devices.map((d) => (
                  <tr key={d.deviceId}>
                    <td>{d.deviceName}</td>
                    <td>
                      {DEVICE_STATUS[d.status] ?? d.status}
                      {d.errorMessage ? <div className="faint" style={{ fontSize: 12 }}>{d.errorMessage}</div> : null}
                    </td>
                    <td className="n">{formatAgoJa(d.checkedAt, nowDate)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="muted">このアカウントを報告している PC はありません。</p>
        )}
      </section>

      <form className="section" onSubmit={save} aria-labelledby="set-h">
        <h2 id="set-h">アカウント設定</h2>
        <div className="row" style={{ marginBottom: 16, gap: 22 }}>
          <label className="check">
            <input type="checkbox" checked={account.favorite ?? false} onChange={() => void toggle('favorite')} /> お気に入り
          </label>
          <label className="check">
            <input type="checkbox" checked={account.hidden ?? false} onChange={() => void toggle('hidden')} /> ダッシュボードとウィジェットで非表示
          </label>
        </div>
        <div className="field">
          <label htmlFor="dn">表示名（報告された名前: {account.reportedLabel}）</label>
          <input id="dn" className="input" value={form.displayName} onChange={(e) => setForm({ ...form, displayName: e.target.value })} maxLength={120} placeholder={account.reportedLabel} />
        </div>
        <div className="grid-fields">
          <div className="field">
            <label htmlFor="plan">プラン</label>
            <input id="plan" className="input" value={form.plan} onChange={(e) => setForm({ ...form, plan: e.target.value })} maxLength={80} />
          </div>
          <div className="field">
            <label htmlFor="price">料金</label>
            <input id="price" className="input" type="number" min={0} step="0.01" value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} />
          </div>
          <div className="field">
            <label htmlFor="cur">通貨</label>
            <input id="cur" className="input" value={form.currency} onChange={(e) => setForm({ ...form, currency: e.target.value.toUpperCase().slice(0, 3) })} />
          </div>
          <div className="field">
            <label htmlFor="cycle">請求周期</label>
            <select id="cycle" className="input" value={form.cycle} onChange={(e) => setForm({ ...form, cycle: e.target.value })}>
              <option value="monthly">月額</option>
              <option value="yearly">年額</option>
              <option value="other">その他</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor="renew">次回更新日</label>
            <input id="renew" className="input" type="date" value={form.renewsAt} onChange={(e) => setForm({ ...form, renewsAt: e.target.value })} />
          </div>
        </div>
        <div className="field">
          <label htmlFor="notes">メモ</label>
          <input id="notes" className="input" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} maxLength={500} />
        </div>
        <div className="row">
          <button className="btn btn-primary" type="submit">
            保存
          </button>
          <button className="btn btn-danger" type="button" onClick={() => void remove()} style={{ marginLeft: 'auto' }}>
            アカウントのデータを削除
          </button>
        </div>
        {msg && (
          <p className="muted" role="status">
            {msg}
          </p>
        )}
      </form>
    </div>
  );
}
