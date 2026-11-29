// Renders the widget (via the mock runtime) to an HTML approximation for visual checks:
//   pnpm --filter @aiusage/scriptable preview  -> writes test-results/preview.html
import { mkdirSync, writeFileSync } from 'node:fs';
import { buildWidgetPayload } from '@aiusage/core/view';
import { loadScript } from './mock-runtime.mjs';

const now = new Date();
const at = new Date(now.getTime() - 4 * 60_000).toISOString();
const inH = (h) => new Date(now.getTime() + h * 3600_000).toISOString();
const p = (key, label, used, h, extra = {}) => ({ key, label, unit: 'percent', windowKind: 'rolling', usedPercent: used, status: 'ok', resetsAt: inH(h), observedAt: at, confidence: 'official', ...extra });
const accounts = [
  { id: 'a', provider: 'openai', label: 'OpenAI A', plan: 'plus', status: 'ok', pools: [p('5h', '5h', 18, 2.2), p('w', 'Weekly', 58, 70, { windowKind: 'weekly' })] },
  { id: 'b', provider: 'openai', label: 'OpenAI B', plan: 'plus', status: 'ok', pools: [p('5h', '5h', 85, 1.1), p('w', 'Weekly', 24, 30, { windowKind: 'weekly' })] },
  { id: 'c', provider: 'anthropic', label: 'Anthropic A', plan: 'Max', status: 'ok', favorite: true, pools: [p('s', 'Session', 8, 2.1), p('w', 'Weekly', 23, 90, { windowKind: 'weekly' })] },
  { id: 'd', provider: 'anthropic', label: 'Anthropic B', plan: 'Max', status: 'ok', pools: [p('s', 'Session', 94, 0.6), p('w', 'Weekly', 81, 40, { windowKind: 'weekly' })] },
  { id: 'e', provider: 'google', label: 'Google A', plan: 'AI Pro', status: 'ok', pools: [p('g', 'Gemini', 33, 100, { windowKind: 'weekly' })] },
  { id: 'f', provider: 'xai', label: 'xAI A', plan: 'SuperGrok', status: 'unsupported', pools: [] },
];
const payload = buildWidgetPayload(accounts, [{ id: 'pc', name: 'PC', lastSeenAt: at, intervalSeconds: 900 }], { now });

const color = (c, dark) => (!c ? 'inherit' : c.dynamic ? (dark ? c.dynamic[1].hex : c.dynamic[0].hex) : c.hex);
function html(n, dark) {
  if (n.type === 'text') {
    return `<span style="font-size:${n.font.size}px;font-weight:${/semibold|bold/i.test(n.font.name) ? 600 : 400};color:${color(n.textColor, dark)};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;line-height:1.25;${/semibold|bold/i.test(n.font.name) ? 'flex:none' : 'min-width:0'}">${n.text.replace(/</g, '&lt;')}</span>`;
  }
  if (n.type === 'spacer') return n.length === null ? '<div style="flex:1"></div>' : `<div style="flex:none;width:${n.length}px;height:${n.length}px"></div>`;
  if (n.type === 'image') {
    const [track, fill] = n.image.drawn;
    return `<div style="flex:none;position:relative;width:${n.imageSize.width}px;height:${n.imageSize.height}px;border-radius:9px;background:${track ? track.color.hex + '40' : '#8884'}">${fill ? `<div style="position:absolute;inset:0 auto 0 0;width:${fill.w}px;border-radius:9px;background:${fill.color.hex}"></div>` : ''}</div>`;
  }
  const dir = n.layout === 'vertical' ? 'column' : 'row';
  const size = n.size ? `width:${n.size.width}px;flex:none;` : 'min-width:0;';
  const pad = n.padding ? `padding:${n.padding.t}px ${n.padding.r}px ${n.padding.b}px ${n.padding.l}px;` : '';
  return `<div style="display:flex;flex-direction:${dir};${dir === 'row' ? 'align-items:flex-start;' : ''}${size}${pad}${n.children.length ? '' : ''}">${n.children.map((c) => html(c, dark)).join('')}</div>`;
}

const { api } = await loadScript();
let out = '<!doctype html><meta charset="utf-8"><body style="margin:0;padding:20px;background:#777;font-family:-apple-system,system-ui,sans-serif;display:flex;flex-wrap:wrap;gap:20px">';
for (const dark of [false, true]) {
  for (const fam of ['small', 'medium', 'large']) {
    const w = api.buildWidget(payload, fam, { now, dashboardUrl: 'https://usage.example.com' });
    const s = api.SIZES[fam];
    out += `<div><div style="color:#fff;font-size:12px;margin-bottom:4px">${fam} ${dark ? 'dark' : 'light'}</div><div style="width:${s.w}px;height:${s.h}px;border-radius:22px;overflow:hidden;background:${color(w.backgroundColor, dark)};box-sizing:border-box;display:flex;flex-direction:column">${html(w, dark).replace(/^<div style="display:flex;flex-direction:column;/, '<div style="display:flex;flex-direction:column;height:100%;box-sizing:border-box;')}</div></div>`;
  }
}
mkdirSync('test-results', { recursive: true });
writeFileSync('test-results/preview.html', out + '</body>');
console.log('wrote test-results/preview.html');
