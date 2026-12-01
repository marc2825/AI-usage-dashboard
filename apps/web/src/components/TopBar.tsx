'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api } from '@/lib/client';

const LINKS: Array<[string, string]> = [
  ['/', 'ホーム'],
  ['/devices', 'デバイス'],
  ['/settings', '設定'],
];

export type Theme = 'dark' | 'light' | 'system';
export const THEME_TEXT: Record<Theme, string> = { dark: 'ダーク', light: 'ライト', system: '自動' };
const THEME_EVENT = 'aiu-theme-change';

function readTheme(): Theme {
  try {
    const t = localStorage.getItem('aiu-theme');
    if (t === 'light' || t === 'system') return t;
  } catch {
    /* ignore */
  }
  return 'dark';
}

function applyTheme(t: Theme) {
  try {
    if (t === 'dark') localStorage.removeItem('aiu-theme');
    else localStorage.setItem('aiu-theme', t);
  } catch {
    /* ignore */
  }
  if (t === 'dark') document.documentElement.removeAttribute('data-theme');
  else document.documentElement.setAttribute('data-theme', t);
  window.dispatchEvent(new Event(THEME_EVENT));
}

/** Current theme (dark is the default) and a setter shared by every theme control. */
export function useTheme(): [Theme, (t: Theme) => void] {
  const [theme, setTheme] = useState<Theme>('dark');
  useEffect(() => {
    const sync = () => setTheme(readTheme());
    sync();
    window.addEventListener(THEME_EVENT, sync);
    return () => window.removeEventListener(THEME_EVENT, sync);
  }, []);
  return [theme, applyTheme];
}

export function ThemeToggle() {
  const [theme, set] = useTheme();
  const next: Theme = theme === 'dark' ? 'light' : theme === 'light' ? 'system' : 'dark';
  return (
    <button className="linkbtn hide-narrow" type="button" onClick={() => set(next)} aria-label={`テーマ: ${THEME_TEXT[theme]}（${THEME_TEXT[next]}に切り替え）`}>
      {THEME_TEXT[theme]}
    </button>
  );
}

export function ThemeChoice() {
  const [theme, set] = useTheme();
  return (
    <div className="seg-ctl" role="group" aria-label="テーマ">
      {(['dark', 'light', 'system'] as const).map((t) => (
        <button key={t} type="button" aria-pressed={theme === t} onClick={() => set(t)}>
          {THEME_TEXT[t]}
        </button>
      ))}
    </div>
  );
}

export async function logout() {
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
}

export function TopBar({ children }: { children?: React.ReactNode }) {
  const path = usePathname();
  return (
    <header className="topbar">
      <div className="topbar-inner">
        <Link href="/" className="brand">
          AI Usage
        </Link>
        <nav className="nav" aria-label="メイン">
          {LINKS.map(([href, label]) => (
            <Link key={href} href={href} aria-current={(href === '/' ? path === '/' : path.startsWith(href)) ? 'page' : undefined}>
              {label}
            </Link>
          ))}
        </nav>
        <div className="top-right">
          {children}
          <ThemeToggle />
          <button className="linkbtn hide-narrow" type="button" onClick={() => void logout()}>
            ログアウト
          </button>
        </div>
      </div>
    </header>
  );
}
