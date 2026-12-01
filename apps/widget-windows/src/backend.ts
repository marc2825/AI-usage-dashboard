/**
 * Bridge to the Rust side. In a normal browser (preview / screenshots) a mock
 * backend with fictional demo data is used instead.
 */
import type { WidgetPayload } from '@aiusage/core/view';

export interface Settings {
  mode: 'cloud' | 'local';
  cloudUrl: string;
  localUrl: string;
  pollSeconds: number;
  opacity: number;
  compact: boolean;
  /** 'list' = instrument list, 'dial' = 12-hour reset clock. */
  view: 'list' | 'dial';
  alwaysOnTop: boolean;
  notifications: boolean;
  notifyThreshold: number;
  autostart: boolean;
}

export interface FetchResult {
  ok: boolean;
  notModified?: boolean;
  status: number;
  payload?: WidgetPayload;
  error?: string;
}

export interface Backend {
  getSettings(): Promise<Settings>;
  saveSettings(s: Settings): Promise<Settings>;
  setToken(kind: 'cloud' | 'local', token: string): Promise<void>;
  isConfigured(): Promise<boolean>;
  fetchWidget(): Promise<FetchResult>;
  triggerRefresh(): Promise<boolean>;
  openDashboard(): Promise<void>;
  notify(title: string, body: string): Promise<void>;
  hide(): Promise<void>;
  onEvent(name: string, cb: () => void): Promise<void>;
}

export const DEFAULT_SETTINGS: Settings = {
  mode: 'cloud',
  cloudUrl: '',
  localUrl: 'http://127.0.0.1:47820',
  pollSeconds: 300,
  opacity: 92,
  compact: false,
  view: 'list',
  alwaysOnTop: false,
  notifications: true,
  notifyThreshold: 20,
  autostart: false,
};

function inTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

async function tauriBackend(): Promise<Backend> {
  const { invoke } = await import('@tauri-apps/api/core');
  const { listen } = await import('@tauri-apps/api/event');
  return {
    getSettings: () => invoke<Settings>('get_settings'),
    saveSettings: (settings) => invoke<Settings>('save_settings', { settings }),
    setToken: (kind, token) => invoke('set_token', { kind, token }),
    isConfigured: () => invoke<boolean>('is_configured'),
    fetchWidget: () => invoke<FetchResult>('fetch_widget'),
    triggerRefresh: () => invoke<boolean>('trigger_refresh'),
    openDashboard: () => invoke('open_dashboard'),
    notify: (title, body) => invoke('notify', { title, body }),
    hide: () => invoke('hide_window'),
    onEvent: async (name, cb) => {
      await listen(name, cb);
    },
  };
}

function mockBackend(): Backend {
  let s: Settings = { ...DEFAULT_SETTINGS, cloudUrl: 'https://usage.example.com' };
  const params = new URLSearchParams(location.search);
  if (params.get('compact') === '1') s.compact = true;
  if (params.get('view') === 'dial') s.view = 'dial';
  return {
    getSettings: async () => s,
    saveSettings: async (n) => (s = n),
    setToken: async () => undefined,
    isConfigured: async () => true,
    fetchWidget: async () => {
      const { demoPayload } = await import('./demo');
      return { ok: true, status: 200, payload: demoPayload(new Date()) };
    },
    triggerRefresh: async () => true,
    openDashboard: async () => undefined,
    notify: async () => undefined,
    hide: async () => undefined,
    onEvent: async () => undefined,
  };
}

export async function createBackend(): Promise<Backend> {
  return inTauri() ? tauriBackend() : mockBackend();
}
