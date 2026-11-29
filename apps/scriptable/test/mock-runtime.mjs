// Minimal mock of the Scriptable runtime: builds an inspectable widget tree and
// estimates layout size so tests can verify that content fits each widget family.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('../ai-usage-widget.js', import.meta.url));

class Color {
  constructor(hex, alpha = 1) { this.hex = hex; this.alpha = alpha; }
  static dynamic(light, dark) { return { dynamic: [light, dark] }; }
}
const Font = new Proxy({}, { get: (_, name) => (size) => ({ name, size }) });
class Size { constructor(w, h) { this.width = w; this.height = h; } }
class Rect { constructor(x, y, w, h) { Object.assign(this, { x, y, w, h }); } }
class Path { constructor() { this.rects = []; } addRoundedRect(r) { this.rects.push(r); } }
class DrawContext {
  constructor() { this.size = new Size(0, 0); this.opaque = true; this.respectScreenScale = false; this.fills = []; }
  addPath(p) { this.path = p; }
  setFillColor(c) { this.fills.push(c.hex); this.color = c; }
  fillPath() { (this.drawn ??= []).push({ color: this.color, w: this.path?.rects?.[0]?.w ?? 0 }); }
  getImage() { return { kind: 'image', size: this.size, fills: this.fills, drawn: this.drawn ?? [] }; }
}
class Node { constructor(type) { this.type = type; } }
class WidgetStack extends Node {
  constructor() { super('stack'); this.children = []; this.layout = 'horizontal'; this.spacing = 0; }
  layoutHorizontally() { this.layout = 'horizontal'; }
  layoutVertically() { this.layout = 'vertical'; }
  centerAlignContent() {}
  topAlignContent() {}
  addText(text) { const t = new Node('text'); t.text = String(text); t.font = { size: 17 }; this.children.push(t); return t; }
  addImage(img) { const i = new Node('image'); i.image = img; i.imageSize = img.size; this.children.push(i); return i; }
  addSpacer(length) { const s = new Node('spacer'); s.length = length ?? null; this.children.push(s); return s; }
  addStack() { const s = new WidgetStack(); this.children.push(s); return s; }
  addDate(d) { return this.addText(d.toISOString()); }
}
class ListWidget extends WidgetStack {
  constructor() { super(); this.layout = 'vertical'; this.padding = { t: 16, l: 16, b: 16, r: 16 }; this.presented = null; }
  setPadding(t, l, b, r) { this.padding = { t, l, b, r }; }
  async presentSmall() { this.presented = 'small'; }
  async presentMedium() { this.presented = 'medium'; }
  async presentLarge() { this.presented = 'large'; }
}

export function measure(n) {
  if (n.type === 'text') {
    const s = n.font?.size ?? 17;
    return { w: Math.min(n.text.length * s * 0.55, 10_000) * (n.minimumScaleFactor ?? 1), h: s * 1.25 };
  }
  if (n.type === 'image') return { w: n.imageSize.width, h: n.imageSize.height };
  if (n.type === 'spacer') return { w: n.length ?? 0, h: n.length ?? 0, flexible: n.length === null };
  const kids = n.children.map(measure);
  if (n.layout === 'vertical') {
    return { w: Math.max(0, ...kids.map((k) => (k.flexible ? 0 : k.w))), h: kids.reduce((a, k) => a + (k.flexible ? 0 : k.h), 0) + n.spacing * Math.max(0, kids.length - 1) };
  }
  return { w: kids.reduce((a, k) => a + (k.flexible ? 0 : k.w), 0) + n.spacing * Math.max(0, kids.length - 1), h: Math.max(0, ...kids.map((k) => (k.flexible ? 0 : k.h))) };
}

export function texts(n, out = []) {
  if (n.type === 'text') out.push(n.text);
  for (const c of n.children ?? []) texts(c, out);
  return out;
}
export function images(n, out = []) {
  if (n.type === 'image') out.push(n);
  for (const c of n.children ?? []) images(c, out);
  return out;
}

/**
 * Load the script with mock globals. `env` controls config/args, keychain contents,
 * files and the HTTP response.
 */
export async function loadScript(env = {}) {
  const keychain = new Map(Object.entries(env.keychain ?? {}));
  const files = new Map(Object.entries(env.files ?? {}));
  const state = { widget: null, completed: false, requests: [], alerts: [] };
  const Keychain = { contains: (k) => keychain.has(k), get: (k) => keychain.get(k), set: (k, v) => keychain.set(k, v), remove: (k) => keychain.delete(k) };
  const FileManager = {
    local: () => ({
      documentsDirectory: () => '/docs',
      joinPath: (a, b) => `${a}/${b}`,
      fileExists: (p) => files.has(p),
      readString: (p) => files.get(p),
      writeString: (p, s) => files.set(p, s),
    }),
  };
  class Request {
    constructor(url) { this.url = url; this.headers = {}; this.timeoutInterval = 60; this.response = null; }
    async loadJSON() {
      state.requests.push({ url: this.url, headers: this.headers });
      const r = typeof env.respond === 'function' ? await env.respond(this) : env.respond;
      if (!r) throw new Error('The Internet connection appears to be offline.');
      this.response = { statusCode: r.status };
      return r.body;
    }
  }
  class Alert {
    constructor() { this.fields = []; this.actions = []; state.alerts.push(this); }
    addTextField(p, v) { this.fields.push(v ?? ''); }
    addSecureTextField(p, v) { this.fields.push(v ?? ''); }
    addAction(t) { this.actions.push(t); }
    addDestructiveAction(t) { this.actions.push(t); }
    addCancelAction() {}
    async presentAlert() { const a = (env.alertAnswers ?? []).shift(); if (a && a.fields) this.fields = a.fields; return a ? a.choice : -1; }
    textFieldValue(i) { return this.fields[i]; }
  }
  const Script = { setWidget: (w) => (state.widget = w), complete: () => (state.completed = true) };
  const config = { runsInWidget: !env.inApp, runsInApp: !!env.inApp, widgetFamily: env.family ?? 'medium' };
  const args = { widgetParameter: env.parameter ?? null };
  const module = { exports: {} };
  globalThis.__AIUSAGE_TEST__ = true;
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const fn = new AsyncFunction('module', 'Color', 'Font', 'Size', 'Rect', 'Path', 'DrawContext', 'ListWidget', 'Request', 'Keychain', 'FileManager', 'Script', 'config', 'args', 'Alert', readFileSync(SCRIPT, 'utf8'));
  await fn(module, Color, Font, Size, Rect, Path, DrawContext, ListWidget, Request, Keychain, FileManager, Script, config, args, Alert);
  return { api: module.exports, state, keychain, files };
}
