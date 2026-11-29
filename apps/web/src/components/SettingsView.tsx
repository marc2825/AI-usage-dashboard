'use client';

import { useState } from 'react';
import { formatAgo } from '@aiusage/core/format';
import { api } from '@/lib/client';

interface TokenRow {
  id: string;
  kind: string;
  name: string;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
}
interface Settings {
  thresholds: { good: number; warn: number };
  staleAfterMinutes: number;
  emailDisplay: 'masked' | 'full';
  retentionDays: number;
}

export function SettingsView({ initialTokens, initialSettings, email, origin }: { initialTokens: TokenRow[]; initialSettings: Settings; email: string; origin: string }) {
  const [tokens, setTokens] = useState(initialTokens);
  const [s, setS] = useState(initialSettings);
  const [created, setCreated] = useState<string | null>(null);
  const [tokenName, setTokenName] = useState('iPhone widget');
  const [msg, setMsg] = useState<string | null>(null);
  const [pw, setPw] = useState({ current: '', next: '' });
  const now = new Date();

  const reloadTokens = async () => setTokens((await api<{ tokens: TokenRow[] }>('/tokens')).tokens);
  const createToken = async () => {
    const r = await api<{ token: string }>('/tokens', { method: 'POST', body: { name: tokenName || 'widget' } });
    setCreated(r.token);
    await reloadTokens();
  };
  const revoke = async (id: string) => {
    if (!confirm('Revoke this token? Widgets using it stop updating.')) return;
    await api(`/tokens/${id}`, { method: 'DELETE' });
    await reloadTokens();
  };
  const saveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const r = await api<{ settings: Settings }>('/settings', { method: 'PATCH', body: s });
      setS(r.settings);
      setMsg('Settings saved.');
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'failed');
    }
  };
  const changePw = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api('/auth/password', { method: 'POST', body: pw });
      setPw({ current: '', next: '' });
      setMsg('Password changed. Other sessions were signed out.');
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'failed');
    }
  };

  const widgetTokens = tokens.filter((t) => t.kind === 'widget');
  return (
    <div>
      {msg && (
        <div className="alert" role="status">
          {msg}
        </div>
      )}
      <section className="card panel" aria-label="Widget tokens">
        <h2>Widget tokens (read-only)</h2>
        <p className="muted" style={{ fontSize: 14, marginTop: 0 }}>
          For the iPhone (Scriptable) and Windows widgets. A widget token can only read usage; it cannot change anything. Widget API:{' '}
          <span className="code">{origin}/api/v1/widget</span>
        </p>
        <div className="row">
          <input className="input" style={{ maxWidth: 240 }} value={tokenName} onChange={(e) => setTokenName(e.target.value)} aria-label="Token name" maxLength={120} />
          <button className="btn btn-primary" type="button" onClick={() => void createToken()}>
            Create token
          </button>
        </div>
        {created && (
          <div className="alert alert-warn" style={{ marginTop: 12 }}>
            <strong>Copy this token now — it will not be shown again.</strong>
            <pre className="code" style={{ marginBottom: 8 }}>{created}</pre>
            <button className="btn" type="button" onClick={() => void navigator.clipboard?.writeText(created)}>
              Copy
            </button>
          </div>
        )}
        {widgetTokens.length > 0 && (
          <div className="table-wrap" style={{ marginTop: 12 }}>
            <table className="table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Token</th>
                  <th>Last used</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {widgetTokens.map((t) => (
                  <tr key={t.id}>
                    <td>{t.name}</td>
                    <td className="code">{t.prefix}</td>
                    <td className="num">{t.revokedAt ? 'revoked' : t.lastUsedAt ? formatAgo(t.lastUsedAt, now) : 'never'}</td>
                    <td>{!t.revokedAt && <button className="btn btn-danger" type="button" onClick={() => void revoke(t.id)}>Revoke</button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <form className="card panel" onSubmit={saveSettings} aria-label="Display settings">
        <h2>Display</h2>
        <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))' }}>
          <div className="field">
            <label htmlFor="good">Green at or above (% remaining)</label>
            <input id="good" className="input" type="number" min={1} max={100} value={s.thresholds.good} onChange={(e) => setS({ ...s, thresholds: { ...s.thresholds, good: Number(e.target.value) } })} />
          </div>
          <div className="field">
            <label htmlFor="warn">Yellow at or above (% remaining)</label>
            <input id="warn" className="input" type="number" min={0} max={99} value={s.thresholds.warn} onChange={(e) => setS({ ...s, thresholds: { ...s.thresholds, warn: Number(e.target.value) } })} />
          </div>
          <div className="field">
            <label htmlFor="stale">Mark data stale after (minutes)</label>
            <input id="stale" className="input" type="number" min={1} value={s.staleAfterMinutes} onChange={(e) => setS({ ...s, staleAfterMinutes: Number(e.target.value) })} />
          </div>
          <div className="field">
            <label htmlFor="email">Email addresses</label>
            <select id="email" className="input" value={s.emailDisplay} onChange={(e) => setS({ ...s, emailDisplay: e.target.value as Settings['emailDisplay'] })}>
              <option value="masked">Masked</option>
              <option value="full">Full (only if a collector shares it)</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor="ret">Keep history (days)</label>
            <input id="ret" className="input" type="number" min={1} max={3650} value={s.retentionDays} onChange={(e) => setS({ ...s, retentionDays: Number(e.target.value) })} />
          </div>
        </div>
        <button className="btn btn-primary" type="submit">
          Save
        </button>
      </form>

      <form className="card panel" onSubmit={changePw} aria-label="Password">
        <h2>Account</h2>
        <p className="muted" style={{ fontSize: 14, marginTop: 0 }}>Signed in as {email}</p>
        <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))' }}>
          <div className="field">
            <label htmlFor="cur">Current password</label>
            <input id="cur" className="input" type="password" autoComplete="current-password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} />
          </div>
          <div className="field">
            <label htmlFor="new">New password (min. 10)</label>
            <input id="new" className="input" type="password" autoComplete="new-password" minLength={10} value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} />
          </div>
        </div>
        <button className="btn" type="submit" disabled={!pw.current || pw.next.length < 10}>
          Change password
        </button>
      </form>
    </div>
  );
}
