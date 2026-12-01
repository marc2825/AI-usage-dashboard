'use client';

import { useState } from 'react';
import { formatAgoJa } from '@aiusage/core/format';
import { api } from '@/lib/client';
import { ThemeChoice, logout } from './TopBar';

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
  const [tokenName, setTokenName] = useState('iPhone ウィジェット');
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
    if (!confirm('このトークンを無効にしますか？ 使っているウィジェットは更新されなくなります。')) return;
    await api(`/tokens/${id}`, { method: 'DELETE' });
    await reloadTokens();
  };
  const saveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const r = await api<{ settings: Settings }>('/settings', { method: 'PATCH', body: s });
      setS(r.settings);
      setMsg('設定を保存しました。');
    } catch (err) {
      setMsg(err instanceof Error ? err.message : '失敗しました');
    }
  };
  const changePw = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api('/auth/password', { method: 'POST', body: pw });
      setPw({ current: '', next: '' });
      setMsg('パスワードを変更しました。ほかのセッションはログアウトされました。');
    } catch (err) {
      setMsg(err instanceof Error ? err.message : '失敗しました');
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
      <section className="section" aria-labelledby="tok-h">
        <h2 id="tok-h">ウィジェット用トークン（読み取り専用）</h2>
        <p className="muted" style={{ fontSize: 14, marginTop: 0 }}>
          iPhone（Scriptable）と Windows のウィジェット用です。使用量を読むことしかできず、設定は変更できません。ウィジェット API:{' '}
          <span className="code">{origin}/api/v1/widget</span>
        </p>
        <div className="row">
          <input className="input" style={{ maxWidth: 240 }} value={tokenName} onChange={(e) => setTokenName(e.target.value)} aria-label="トークンの名前" maxLength={120} />
          <button className="btn btn-primary" type="button" onClick={() => void createToken()}>
            トークンを作成
          </button>
        </div>
        {created && (
          <div className="alert alert-warn" style={{ marginTop: 14 }}>
            <strong>今すぐコピーしてください。このトークンは二度と表示されません。</strong>
            <pre className="code">{created}</pre>
            <button className="btn btn-sm" type="button" onClick={() => void navigator.clipboard?.writeText(created)}>
              コピー
            </button>
          </div>
        )}
        {widgetTokens.length > 0 && (
          <div className="table-wrap" style={{ marginTop: 16 }}>
            <table className="table">
              <thead>
                <tr>
                  <th>名前</th>
                  <th>トークン</th>
                  <th>最終使用</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {widgetTokens.map((t) => (
                  <tr key={t.id}>
                    <td>{t.name}</td>
                    <td className="code">{t.prefix}</td>
                    <td className="n">{t.revokedAt ? '無効' : t.lastUsedAt ? formatAgoJa(t.lastUsedAt, now) : '未使用'}</td>
                    <td>
                      {!t.revokedAt && (
                        <button className="btn btn-danger btn-sm" type="button" onClick={() => void revoke(t.id)}>
                          無効にする
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <form className="section" onSubmit={saveSettings} aria-labelledby="disp-h">
        <h2 id="disp-h">表示</h2>
        <div className="field">
          <span className="muted" style={{ fontSize: 13 }}>テーマ（この端末）</span>
          <div>
            <ThemeChoice />
          </div>
        </div>
        <div className="grid-fields">
          <div className="field">
            <label htmlFor="good">緑にする残り（% 以上）</label>
            <input id="good" className="input" type="number" min={1} max={100} value={s.thresholds.good} onChange={(e) => setS({ ...s, thresholds: { ...s.thresholds, good: Number(e.target.value) } })} />
          </div>
          <div className="field">
            <label htmlFor="warn">回復待ちにする残り（% 未満）</label>
            <input id="warn" className="input" type="number" min={0} max={99} value={s.thresholds.warn} onChange={(e) => setS({ ...s, thresholds: { ...s.thresholds, warn: Number(e.target.value) } })} />
          </div>
          <div className="field">
            <label htmlFor="stale">古い値とみなすまで（分）</label>
            <input id="stale" className="input" type="number" min={1} value={s.staleAfterMinutes} onChange={(e) => setS({ ...s, staleAfterMinutes: Number(e.target.value) })} />
          </div>
          <div className="field">
            <label htmlFor="email">メールアドレス</label>
            <select id="email" className="input" value={s.emailDisplay} onChange={(e) => setS({ ...s, emailDisplay: e.target.value as Settings['emailDisplay'] })}>
              <option value="masked">一部を隠す</option>
              <option value="full">すべて表示（コレクターが送った場合のみ）</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor="ret">履歴の保存期間（日）</label>
            <input id="ret" className="input" type="number" min={1} max={3650} value={s.retentionDays} onChange={(e) => setS({ ...s, retentionDays: Number(e.target.value) })} />
          </div>
        </div>
        <button className="btn btn-primary" type="submit">
          保存
        </button>
      </form>

      <form className="section" onSubmit={changePw} aria-labelledby="acct-h">
        <h2 id="acct-h">ログイン</h2>
        <p className="muted" style={{ fontSize: 14, marginTop: 0 }}>{email} でログイン中</p>
        <div className="grid-fields">
          <div className="field">
            <label htmlFor="cur">現在のパスワード</label>
            <input id="cur" className="input" type="password" autoComplete="current-password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} />
          </div>
          <div className="field">
            <label htmlFor="new">新しいパスワード（10文字以上）</label>
            <input id="new" className="input" type="password" autoComplete="new-password" minLength={10} value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} />
          </div>
        </div>
        <div className="row">
          <button className="btn" type="submit" disabled={!pw.current || pw.next.length < 10}>
            パスワードを変更
          </button>
          <button className="btn" type="button" onClick={() => void logout()} style={{ marginLeft: 'auto' }}>
            ログアウト
          </button>
        </div>
      </form>
    </div>
  );
}
