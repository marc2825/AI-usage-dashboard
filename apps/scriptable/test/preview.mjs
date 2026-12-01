// Renders the widget (via the mock runtime) to an HTML approximation for visual checks:
//   pnpm --filter @aiusage/scriptable preview  -> writes test-results/preview.html
import { mkdirSync, writeFileSync } from 'node:fs';
import { buildWidgetPayload } from '@aiusage/core/view';
import { loadScript } from './mock-runtime.mjs';

const now = new Date();
const at = new Date(now.getTime() - 4 * 60_000).toISOString();
const inH = (h) => new Date(now.getTime() + h * 3600_000).toISOString();
const wk = { windowKind: 'weekly', windowSeconds: 7 * 86400 };
const p = (key, label, used, h, extra = {}) => ({ key, label, unit: 'percent', windowKind: 'rolling', windowSeconds: 18000, usedPercent: used, status: 'ok', resetsAt: inH(h), observedAt: at, confidence: 'official', ...extra });
// Fictional demo accounts.
const accounts = [
  { id: 'a', provider: 'openai', service: 'codex', label: 'OpenAI A', plan: 'plus', status: 'ok', pools: [p('5h', '5h', 18, 2.25), p('w', 'Weekly', 58, 70, wk), { key: 'cr', label: 'Credits', unit: 'credits', windowKind: 'none', remaining: 112.5, status: 'ok', observedAt: at, confidence: 'official' }] },
  { id: 'b', provider: 'openai', service: 'codex', label: 'OpenAI B', plan: 'plus', status: 'ok', pools: [p('5h', '5h', 85, 1.1), p('w', 'Weekly', 24, 30, wk)] },
  { id: 'c', provider: 'anthropic', service: 'claude', label: 'Anthropic A', plan: 'Max', status: 'ok', favorite: true, pools: [p('s', 'Session (5h)', 8, 2.25), p('w', 'Weekly (all models)', 23, 90, wk)] },
  { id: 'd', provider: 'anthropic', service: 'claude', label: 'Anthropic B', plan: 'Max', status: 'ok', pools: [p('s', 'Session (5h)', 94, 0.6), p('w', 'Weekly (all models)', 81, 40, wk), p('f', 'Weekly (Fable)', 30, 40, { ...wk, parentKey: 'w', models: ['Fable'] })] },
  { id: 'e', provider: 'google', service: 'antigravity', label: 'Google A', plan: 'AI Pro', status: 'ok', pools: [p('g', 'Gemini weekly', 33, 100, wk)] },
  { id: 'f', provider: 'xai', service: 'grok', label: 'xAI A', plan: 'SuperGrok', status: 'unsupported', pools: [] },
];
const payload = buildWidgetPayload(accounts, [{ id: 'pc', name: 'PC', lastSeenAt: at, intervalSeconds: 900 }], { now, sort: 'board' });

const css = (c) => (!c ? 'inherit' : `${c.hex}${c.alpha < 1 ? Math.round(c.alpha * 255).toString(16).padStart(2, '0') : ''}`);
function svg(img, w, h) {
  const body = img.ops
    .map((o) => {
      if (o.op === 'rect') return `<rect x="${o.rect.x}" y="${o.rect.y}" width="${o.rect.w}" height="${o.rect.h}" rx="1.5" fill="${css(o.color)}"/>`;
      if (o.op === 'ellipse') return `<ellipse cx="${o.rect.x + o.rect.w / 2}" cy="${o.rect.y + o.rect.h / 2}" rx="${o.rect.w / 2}" ry="${o.rect.h / 2}" fill="${css(o.color)}"/>`;
      if (o.op === 'stroke') return `<polyline fill="none" stroke="${css(o.color)}" stroke-width="${o.width}" points="${o.points.map((pt) => `${pt.x},${pt.y}`).join(' ')}"/>`;
      if (o.op === 'text') return `<text x="${o.rect.x + o.rect.w / 2}" y="${o.rect.y + o.font.size}" text-anchor="middle" font-size="${o.font.size}" font-weight="${/semibold|medium/i.test(o.font.name) ? 600 : 400}" fill="${css(o.color)}">${o.text}</text>`;
      return '';
    })
    .join('');
  return `<svg width="${w}" height="${h}" viewBox="0 0 ${img.size.width} ${img.size.height}" style="flex:none">${body}</svg>`;
}
function html(n) {
  if (n.type === 'text') {
    const bold = /semibold|medium/i.test(n.font.name);
    return `<span style="font-size:${n.font.size}px;font-weight:${bold ? 600 : 400};color:${css(n.textColor)};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;line-height:1.25;min-width:0">${n.text.replace(/</g, '&lt;')}</span>`;
  }
  if (n.type === 'spacer') return n.length === null ? '<div style="flex:1"></div>' : `<div style="flex:none;width:${n.length}px;height:${n.length}px"></div>`;
  if (n.type === 'image') return svg(n.image, n.imageSize.width, n.imageSize.height);
  const dir = n.layout === 'vertical' ? 'column' : 'row';
  const size = n.size ? `${n.size.width ? `width:${n.size.width}px;` : ''}flex:none;` : 'min-width:0;';
  return `<div style="display:flex;flex-direction:${dir};${dir === 'row' ? 'align-items:center;' : ''}${size}">${n.children.map(html).join('')}</div>`;
}

const { api } = await loadScript();
let out = '<!doctype html><meta charset="utf-8"><body style="margin:0;padding:20px;background:#777;font-family:-apple-system,system-ui,sans-serif;display:flex;flex-wrap:wrap;gap:20px;align-items:flex-start">';
for (const [fam, parameter] of [['small', ''], ['small', 'dial'], ['medium', ''], ['medium', 'dial'], ['large', ''], ['large', 'dial'], ['accessoryCircular', ''], ['accessoryRectangular', '']]) {
  const w = api.buildWidget(payload, fam, { now, parameter, dashboardUrl: 'https://usage.example.com' });
  const s = api.SIZES[fam];
  const pad = `padding:${w.padding.t}px ${w.padding.r}px ${w.padding.b}px ${w.padding.l}px;`;
  const bg = fam.startsWith('accessory') ? '#333' : css(w.backgroundColor);
  out += `<div><div style="color:#fff;font-size:12px;margin-bottom:4px">${fam}${parameter ? ` (${parameter})` : ''}</div><div style="width:${s.w}px;height:${s.h}px;border-radius:${fam === 'accessoryCircular' ? '50%' : '22px'};overflow:hidden;background:${bg};box-sizing:border-box;${pad}display:flex;flex-direction:column">${html(w).replace(/^<div style="display:flex;flex-direction:column;/, '<div style="display:flex;flex-direction:column;height:100%;')}</div></div>`;
}
mkdirSync('test-results', { recursive: true });
writeFileSync('test-results/preview.html', out + '</body>');
console.log('wrote test-results/preview.html');
