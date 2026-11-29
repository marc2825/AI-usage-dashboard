'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api } from '@/lib/client';

const LINKS: Array<[string, string]> = [
  ['/', 'Dashboard'],
  ['/devices', 'Devices'],
  ['/settings', 'Settings'],
];

export function ThemeToggle() {
  const [theme, setTheme] = useState<'system' | 'light' | 'dark'>('system');
  useEffect(() => {
    try {
      const t = localStorage.getItem('aiu-theme');
      if (t === 'light' || t === 'dark') setTheme(t);
    } catch {
      /* ignore */
    }
  }, []);
  const apply = (t: 'system' | 'light' | 'dark') => {
    setTheme(t);
    try {
      if (t === 'system') localStorage.removeItem('aiu-theme');
      else localStorage.setItem('aiu-theme', t);
    } catch {
      /* ignore */
    }
    if (t === 'system') document.documentElement.removeAttribute('data-theme');
    else document.documentElement.setAttribute('data-theme', t);
  };
  const next = theme === 'system' ? 'dark' : theme === 'dark' ? 'light' : 'system';
  return (
    <button className="btn btn-ghost btn-icon" type="button" onClick={() => apply(next)} aria-label={`Theme: ${theme}. Switch to ${next}`} title={`Theme: ${theme}`}>
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
        {theme === 'dark' ? (
          <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" />
        ) : theme === 'light' ? (
          <>
            <circle cx="12" cy="12" r="4" />
            <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
          </>
        ) : (
          <>
            <circle cx="12" cy="12" r="9" />
            <path d="M12 3a9 9 0 0 1 0 18z" fill="currentColor" />
          </>
        )}
      </svg>
    </button>
  );
}

export function TopBar() {
  const path = usePathname();
  const logout = async () => {
    try {
      await api('/auth/logout', { method: 'POST' });
    } finally {
      try {
        localStorage.removeItem('aiu-last-latest');
      } catch {
        /* ignore */
      }
      window.location.href = '/login';
    }
  };
  return (
    <header className="topbar">
      <div className="topbar-inner">
        <Link href="/" className="brand">
          <img src="/icon.svg" alt="" width={22} height={22} />
          <span className="brand-text">AI Usage</span>
        </Link>
        <nav className="nav" aria-label="Main">
          {LINKS.map(([href, label]) => (
            <Link key={href} href={href} aria-current={(href === '/' ? path === '/' : path.startsWith(href)) ? 'page' : undefined}>
              {label}
            </Link>
          ))}
          <ThemeToggle />
          <button className="btn btn-ghost" type="button" onClick={logout} style={{ fontSize: 14 }}>
            Sign out
          </button>
        </nav>
      </div>
    </header>
  );
}
