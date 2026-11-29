'use client';

import { useEffect, useMemo, useState } from 'react';
import { buildAccount, type AccountInput } from '@aiusage/core/view';
import { formatAgo } from '@aiusage/core/format';
import { usageUrlFor } from '@aiusage/core/providers';
import type { Thresholds } from '@aiusage/core/quota';
import { api, useTick } from '@/lib/client';
import { HistoryChart, type HistoryPoint } from './HistoryChart';
import { PoolMeter } from './Meter';

export interface Detail extends AccountInput {
  displayName: string | null;
  reportedLabel: string;
  fingerprintKind: string;
  subscription: { planName: string | null; priceAmount: string | null; currency: string | null; billingCycle: string | null; renewsAt: string | null; notes: string | null } | null;
  devices: Array<{ deviceId: string; deviceName: string; status: string; errorCode: string | null; errorMessage: string | null; checkedAt: string }>;
}

export function AccountDetailView({ account: initial, thresholds, staleAfterMinutes }: { account: Detail; thresholds: Thresholds; staleAfterMinutes: number }) {
  const [account, setAccount] = useState(initial);
  const [days, setDays] = useState(7);
  const [history, setHistory] = useState<Record<string, { points: HistoryPoint[]; unit: string; label: string }>>({});
  const [msg, setMsg] = useState<string | null>(null);
  const now = useTick(30_000);
  const view = useMemo(() => buildAccount(account, { now: new Date(now), thresholds, staleAfterSeconds: staleAfterMinutes * 60 }), [account, now, thresholds, staleAfterMinutes]);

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
      setMsg('Saved.');
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'save failed');
    }
  };

  const toggle = async (key: 'favorite' | 'hidden') => {
    const value = !account[key];
    setAccount({ ...account, [key]: value });
    await api(`/accounts/${account.id}`, { method: 'PATCH', body: { [key]: value } }).catch((e) => setMsg(String(e.message ?? e)));
  };

  const remove = async () => {
    if (!confirm('Delete this account and its history from the dashboard? Collectors that still report it will re-create it.')) return;
    await api(`/accounts/${account.id}`, { method: 'DELETE' });
    window.location.href = '/';
  };

  const usage = usageUrlFor(account.provider, account.service);
  return (
    <div>
      <div className="row" style={{ marginBottom: 12 }}>
        <span className="chip">{view.providerName}</span>
        {account.service && <span className="chip">{account.service}</span>}
        {view.plan && <span className="chip">{view.plan}</span>}
        <span className="chip">{view.statusText}</span>
        <span className="chip" title="How this account is matched across devices">{account.fingerprintKind === 'provider' ? 'merged across devices' : 'device-local identity'}</span>
        {usage && (
          <a href={usage} target="_blank" rel="noopener noreferrer" style={{ fontSize: 13 }}>
            Official usage page ↗
          </a>
        )}
      </div>

      <section className="card panel" aria-label="Current usage">
        <h2>Current usage</h2>
        <div style={{ display: 'grid', gap: 12 }}>
          {view.pools.length ? view.pools.map((p) => <PoolMeter key={p.key} pool={p} now={now} showSource />) : <p className="muted">Usage: unavailable {view.errorMessage ? `— ${view.errorMessage}` : ''}</p>}
        </div>
      </section>

      <section className="card panel" aria-label="History">
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
          <h2 style={{ margin: 0 }}>History</h2>
          <div className="seg" role="group" aria-label="Period">
            {[1, 7, 30].map((d) => (
              <button key={d} type="button" aria-pressed={days === d} onClick={() => setDays(d)}>
                {d === 1 ? '24h' : `${d}d`}
              </button>
            ))}
          </div>
        </div>
        <div style={{ display: 'grid', gap: 20 }}>
          {view.pools.map((p) => (
            <HistoryChart key={p.key} title={p.label} points={history[p.key]?.points ?? []} unit={history[p.key]?.unit ?? p.unit} />
          ))}
        </div>
      </section>

      <section className="card panel" aria-label="Devices reporting this account">
        <h2>Devices</h2>
        {account.devices.length ? (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Device</th>
                  <th>Status</th>
                  <th>Checked</th>
                </tr>
              </thead>
              <tbody>
                {account.devices.map((d) => (
                  <tr key={d.deviceId}>
                    <td>{d.deviceName}</td>
                    <td>
                      {d.status}
                      {d.errorMessage ? <div className="faint" style={{ fontSize: 12 }}>{d.errorMessage}</div> : null}
                    </td>
                    <td className="num">{formatAgo(d.checkedAt, new Date(now))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="muted">No device has reported this account.</p>
        )}
      </section>

      <form className="card panel" onSubmit={save} aria-label="Account settings">
        <h2>Account settings</h2>
        <div className="row" style={{ marginBottom: 12 }}>
          <label className="row">
            <input type="checkbox" checked={account.favorite ?? false} onChange={() => void toggle('favorite')} /> Favorite
          </label>
          <label className="row">
            <input type="checkbox" checked={account.hidden ?? false} onChange={() => void toggle('hidden')} /> Hide from dashboard & widgets
          </label>
        </div>
        <div className="field">
          <label htmlFor="dn">Display name (reported: {account.reportedLabel})</label>
          <input id="dn" className="input" value={form.displayName} onChange={(e) => setForm({ ...form, displayName: e.target.value })} maxLength={120} placeholder={account.reportedLabel} />
        </div>
        <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))' }}>
          <div className="field">
            <label htmlFor="plan">Plan</label>
            <input id="plan" className="input" value={form.plan} onChange={(e) => setForm({ ...form, plan: e.target.value })} maxLength={80} />
          </div>
          <div className="field">
            <label htmlFor="price">Price</label>
            <input id="price" className="input" type="number" min={0} step="0.01" value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} />
          </div>
          <div className="field">
            <label htmlFor="cur">Currency</label>
            <input id="cur" className="input" value={form.currency} onChange={(e) => setForm({ ...form, currency: e.target.value.toUpperCase().slice(0, 3) })} />
          </div>
          <div className="field">
            <label htmlFor="cycle">Billing</label>
            <select id="cycle" className="input" value={form.cycle} onChange={(e) => setForm({ ...form, cycle: e.target.value })}>
              <option value="monthly">Monthly</option>
              <option value="yearly">Yearly</option>
              <option value="other">Other</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor="renew">Renews on</label>
            <input id="renew" className="input" type="date" value={form.renewsAt} onChange={(e) => setForm({ ...form, renewsAt: e.target.value })} />
          </div>
        </div>
        <div className="field">
          <label htmlFor="notes">Notes</label>
          <input id="notes" className="input" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} maxLength={500} />
        </div>
        <div className="row">
          <button className="btn btn-primary" type="submit">
            Save
          </button>
          <button className="btn btn-danger" type="button" onClick={() => void remove()} style={{ marginLeft: 'auto' }}>
            Delete account data
          </button>
        </div>
        {msg && <p className="muted" role="status">{msg}</p>}
      </form>
    </div>
  );
}
