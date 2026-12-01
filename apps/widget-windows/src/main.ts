import '@fontsource-variable/archivo/wdth.css';
import './style.css';
import type { WidgetPayload } from '@aiusage/core/view';
import { evaluateNotifications, type NotifyState } from './notify';
import { footerText, renderPayload } from './render';
import { createBackend, type Backend, type Settings } from './backend';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const NOTIFY_KEY = 'aiu-widget-notify';
const CACHE_KEY = 'aiu-widget-last';

let backend: Backend;
let settings: Settings;
let payload: WidgetPayload | null = null;
let lastError: string | null = null;
let fromCache = false;
let timer: number | undefined;

function loadJson<T>(key: string, fallback: T): T {
  try {
    return (JSON.parse(localStorage.getItem(key) ?? 'null') as T) ?? fallback;
  } catch {
    return fallback;
  }
}
function saveJson(key: string, v: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch {
    /* storage unavailable */
  }
}

function applyLook() {
  document.documentElement.style.setProperty('--alpha', String(Math.min(1, Math.max(0.35, settings.opacity / 100))));
  document.body.classList.toggle('compact', settings.compact);
  $('btn-pin').setAttribute('aria-pressed', String(settings.alwaysOnTop));
  const dial = settings.view === 'dial';
  $('btn-view').setAttribute('aria-pressed', String(dial));
  $('btn-view').setAttribute('aria-label', dial ? '一覧表示に切り替え' : '時計表示に切り替え');
}

function render() {
  const now = new Date();
  $('content').innerHTML = renderPayload(payload, { now, compact: settings.compact, view: settings.view, source: settings.mode, fromCache, error: lastError });
  $('foot').textContent = footerText(payload, { now, source: settings.mode, view: settings.view });
}

async function refresh(triggerCollector = false) {
  const btn = $<HTMLButtonElement>('btn-refresh');
  btn.disabled = true;
  try {
    if (triggerCollector) await backend.triggerRefresh().catch(() => false);
    const r = await backend.fetchWidget();
    if (r.ok && r.payload) {
      payload = r.payload;
      lastError = null;
      fromCache = false;
      saveJson(CACHE_KEY, payload);
      if (settings.notifications) {
        const res = evaluateNotifications(payload, loadJson<NotifyState>(NOTIFY_KEY, { fired: {} }), settings.notifyThreshold);
        saveJson(NOTIFY_KEY, res.state);
        for (const n of res.notifications.slice(0, 3)) await backend.notify(n.title, n.body).catch(() => undefined);
      }
    } else if (r.ok && r.notModified) {
      lastError = null;
    } else {
      lastError = r.error ?? '取得に失敗しました';
      if (!payload) {
        payload = loadJson<WidgetPayload | null>(CACHE_KEY, null);
        fromCache = !!payload;
      } else fromCache = true;
    }
  } finally {
    btn.disabled = false;
    render();
  }
}

function schedule() {
  if (timer) clearInterval(timer);
  timer = window.setInterval(() => void refresh(false), Math.max(60, settings.pollSeconds) * 1000);
}

function openSettings() {
  const f = $<HTMLFormElement>('settings-form');
  (f.elements.namedItem('mode') as RadioNodeList).value = settings.mode;
  (f.elements.namedItem('view') as RadioNodeList).value = settings.view;
  (f.elements.namedItem('cloudUrl') as HTMLInputElement).value = settings.cloudUrl;
  (f.elements.namedItem('localUrl') as HTMLInputElement).value = settings.localUrl;
  (f.elements.namedItem('pollSeconds') as HTMLInputElement).value = String(settings.pollSeconds);
  (f.elements.namedItem('notifyThreshold') as HTMLInputElement).value = String(settings.notifyThreshold);
  (f.elements.namedItem('opacity') as HTMLInputElement).value = String(settings.opacity);
  (f.elements.namedItem('notifications') as HTMLInputElement).checked = settings.notifications;
  (f.elements.namedItem('autostart') as HTMLInputElement).checked = settings.autostart;
  (f.elements.namedItem('cloudToken') as HTMLInputElement).value = '';
  (f.elements.namedItem('localToken') as HTMLInputElement).value = '';
  $('settings-error').textContent = '';
  $<HTMLDialogElement>('settings').showModal();
}

async function saveSettingsFromForm(): Promise<boolean> {
  const f = $<HTMLFormElement>('settings-form');
  const get = (n: string) => (f.elements.namedItem(n) as HTMLInputElement).value.trim();
  const next: Settings = {
    ...settings,
    mode: (f.elements.namedItem('mode') as RadioNodeList).value === 'local' ? 'local' : 'cloud',
    view: (f.elements.namedItem('view') as RadioNodeList).value === 'dial' ? 'dial' : 'list',
    cloudUrl: get('cloudUrl').replace(/\/+$/, ''),
    localUrl: get('localUrl').replace(/\/+$/, '') || 'http://127.0.0.1:47820',
    pollSeconds: Math.min(3600, Math.max(60, Number(get('pollSeconds')) || 300)),
    notifyThreshold: Math.min(99, Math.max(0, Number(get('notifyThreshold')) || 20)),
    opacity: Math.min(100, Math.max(35, Number(get('opacity')) || 92)),
    notifications: (f.elements.namedItem('notifications') as HTMLInputElement).checked,
    autostart: (f.elements.namedItem('autostart') as HTMLInputElement).checked,
  };
  try {
    const cloudToken = get('cloudToken');
    const localToken = get('localToken');
    if (cloudToken) {
      if (!/^aiu_wid_[A-Za-z0-9_-]{20,}$/.test(cloudToken)) throw new Error('クラウドのトークンは読み取り専用のウィジェット用トークン（aiu_wid_…）を指定してください。');
      await backend.setToken('cloud', cloudToken);
    }
    if (localToken) await backend.setToken('local', localToken);
    settings = await backend.saveSettings(next);
    applyLook();
    schedule();
    void refresh(false);
    return true;
  } catch (e) {
    $('settings-error').textContent = e instanceof Error ? e.message : String(e);
    return false;
  }
}

async function main() {
  backend = await createBackend();
  settings = await backend.getSettings();
  payload = loadJson<WidgetPayload | null>(CACHE_KEY, null);
  fromCache = !!payload;
  applyLook();
  render();

  $('btn-refresh').addEventListener('click', () => void refresh(true));
  $('btn-compact').addEventListener('click', async () => {
    settings = await backend.saveSettings({ ...settings, compact: !settings.compact });
    applyLook();
    render();
  });
  $('btn-view').addEventListener('click', async () => {
    settings = await backend.saveSettings({ ...settings, view: settings.view === 'dial' ? 'list' : 'dial' });
    applyLook();
    render();
  });
  $('btn-pin').addEventListener('click', async () => {
    settings = await backend.saveSettings({ ...settings, alwaysOnTop: !settings.alwaysOnTop });
    applyLook();
  });
  $('btn-dashboard').addEventListener('click', () => void backend.openDashboard());
  $('btn-settings').addEventListener('click', openSettings);
  $('btn-hide').addEventListener('click', () => void backend.hide());
  $('save').addEventListener('click', async (e) => {
    e.preventDefault();
    if (await saveSettingsFromForm()) $<HTMLDialogElement>('settings').close();
  });
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'r') {
      e.preventDefault();
      void refresh(true);
    }
  });
  await backend.onEvent('refresh-requested', () => void refresh(true));
  await backend.onEvent('open-settings', openSettings);
  await backend.onEvent('settings-changed', async () => {
    settings = await backend.getSettings();
    applyLook();
  });
  // Re-render every 30s so countdowns and "updated x ago" stay current between polls.
  window.setInterval(render, 30_000);
  schedule();
  if (!(await backend.isConfigured())) openSettings();
  else void refresh(false);
}

void main();
