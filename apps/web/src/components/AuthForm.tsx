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
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const path = mode === 'setup' ? '/auth/setup' : signup ? '/auth/signup' : '/auth/login';
      await api(path, { method: 'POST', body: mode === 'setup' ? { email, password, ...(setupToken ? { setupToken } : {}) } : { email, password } });
      window.location.href = '/';
    } catch (err) {
      setError(err instanceof Error ? err.message : 'failed');
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={submit} className="card panel" aria-label={mode === 'setup' ? 'Create owner account' : 'Sign in'}>
      <h1 style={{ fontSize: 20, margin: '0 0 4px' }}>{mode === 'setup' ? 'Create the owner account' : signup ? 'Create account' : 'Sign in'}</h1>
      <p className="muted" style={{ margin: '0 0 16px', fontSize: 14 }}>
        {mode === 'setup' ? 'This is a fresh installation. The first account becomes the owner.' : 'AI Usage Dashboard'}
      </p>
      <div className="field">
        <label htmlFor="email">Email</label>
        <input id="email" className="input" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor="password">Password {mode === 'setup' || signup ? '(min. 10 characters)' : ''}</label>
        <input id="password" className="input" type="password" autoComplete={mode === 'setup' || signup ? 'new-password' : 'current-password'} required minLength={mode === 'setup' || signup ? 10 : 1} value={password} onChange={(e) => setPassword(e.target.value)} />
      </div>
      {mode === 'setup' && setupRequiresToken && (
        <div className="field">
          <label htmlFor="setup-token">Setup token (SETUP_TOKEN)</label>
          <input id="setup-token" className="input" type="password" autoComplete="off" value={setupToken} onChange={(e) => setSetupToken(e.target.value)} />
        </div>
      )}
      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}
      <button className="btn btn-primary" type="submit" disabled={busy} style={{ width: '100%' }}>
        {busy ? 'Please wait…' : mode === 'setup' ? 'Create account' : signup ? 'Sign up' : 'Sign in'}
      </button>
      {mode === 'login' && signupAllowed && (
        <p style={{ textAlign: 'center', fontSize: 14, marginBottom: 0 }}>
          <button type="button" className="btn btn-ghost" onClick={() => setSignup(!signup)}>
            {signup ? 'I already have an account' : 'Create an account'}
          </button>
        </p>
      )}
    </form>
  );
}
