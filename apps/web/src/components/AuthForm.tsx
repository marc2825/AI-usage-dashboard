'use client';

import { useState } from 'react';
import { api } from '@/lib/client';

export function AuthForm({ mode, setupRequiresToken, signupAllowed }: { mode: 'login' | 'setup'; setupRequiresToken?: boolean; signupAllowed?: boolean }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [setupToken, setSetupToken] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [signup, setSignup] = useState(false);
  const creating = mode === 'setup' || signup;
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const path = mode === 'setup' ? '/auth/setup' : signup ? '/auth/signup' : '/auth/login';
      await api(path, { method: 'POST', body: mode === 'setup' ? { email, password, ...(setupToken ? { setupToken } : {}) } : { email, password } });
      window.location.href = '/';
    } catch (err) {
      setError(err instanceof Error ? err.message : '失敗しました');
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={submit} aria-label={mode === 'setup' ? 'オーナーアカウントの作成' : 'ログイン'}>
      <span className="brand">AI Usage</span>
      <h1>{mode === 'setup' ? 'オーナーアカウントを作成' : signup ? 'アカウントを作成' : 'ログイン'}</h1>
      <p className="muted" style={{ margin: '0 0 22px', fontSize: 14 }}>
        {mode === 'setup' ? '新しいインストールです。最初のアカウントがオーナーになります。' : 'AI サービスの使用量をまとめて確認します。'}
      </p>
      <div className="field">
        <label htmlFor="email">メールアドレス</label>
        <input id="email" className="input" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor="password">パスワード{creating ? '（10文字以上）' : ''}</label>
        <input id="password" className="input" type="password" autoComplete={creating ? 'new-password' : 'current-password'} required minLength={creating ? 10 : 1} value={password} onChange={(e) => setPassword(e.target.value)} />
      </div>
      {mode === 'setup' && setupRequiresToken && (
        <div className="field">
          <label htmlFor="setup-token">セットアップトークン（SETUP_TOKEN）</label>
          <input id="setup-token" className="input" type="password" autoComplete="off" value={setupToken} onChange={(e) => setSetupToken(e.target.value)} />
        </div>
      )}
      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}
      <button className="btn btn-primary" type="submit" disabled={busy} style={{ width: '100%', marginTop: 6 }}>
        {busy ? 'お待ちください…' : creating ? 'アカウントを作成' : 'ログイン'}
      </button>
      {mode === 'login' && signupAllowed && (
        <p style={{ textAlign: 'center', fontSize: 14, marginBottom: 0 }}>
          <button type="button" className="btn btn-ghost" onClick={() => setSignup(!signup)}>
            {signup ? 'アカウントを持っている' : 'アカウントを作成する'}
          </button>
        </p>
      )}
    </form>
  );
}
