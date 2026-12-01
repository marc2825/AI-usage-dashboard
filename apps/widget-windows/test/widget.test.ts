import { describe, expect, it } from 'vitest';
import { buildWidgetPayload } from '@aiusage/core/view';
import { demoAccounts, demoPayload } from '../src/demo';
import { evaluateNotifications } from '../src/notify';
import { esc, footerText, liveAccount, livePool, renderDialSvg, renderPayload } from '../src/render';
import { buildDial } from '@aiusage/core/dial';

// 21:00 in Tokyo.
const now = new Date('2026-11-29T12:00:00Z');
const TZ = 'Asia/Tokyo';
const opts = { now, compact: false, source: 'cloud' as const, timeZone: TZ };

describe('render (list)', () => {
  it('renders the board in order with lead values and segment meters', () => {
    const html = renderPayload(demoPayload(now), opts);
    const order = [...html.matchAll(/<section class="wr (\w+)" aria-label="([^"（]+)/g)].map((m) => `${m[2]}:${m[1]}`);
    expect(order).toEqual(['Anthropic A:available', 'Google A:available', 'OpenAI A:available', 'Anthropic B:waiting', 'OpenAI B:waiting', 'xAI A:unavailable']);
    expect(html).toContain('<span class="lead">77<small>%</small></span>');
    // Waiting accounts lead with the recovery time (21:00 + 36 min).
    expect(html).toContain('<span class="lead t crit-t">21:36</span>');
    expect(html).toContain('あと36分で回復');
    expect(html).toContain('role="meter"');
    expect(html).toContain('aria-valuetext="残り 82%"');
    expect(html).toContain('Grok CLI が使用量を提供していません');
    expect(html).toContain('非対応');
    // Detailed mode adds "other" pools; nested limits use the effective value.
    expect(html).toContain('クレジット 112.50');
    expect(html).toContain('Fable 19%');
  });

  it('keeps meter rows aligned when an account has no 5-hour window', () => {
    const html = renderPayload(demoPayload(now), opts);
    const google = html.slice(html.indexOf('aria-label="Google A'), html.indexOf('aria-label="OpenAI A'));
    expect(google).toContain('seg-gap');
    expect(google.match(/role="meter"/g)).toHaveLength(1);
  });

  it('escapes untrusted labels', () => {
    const accounts = demoAccounts(now);
    accounts[0]!.label = '<img src=x onerror=alert(1)>';
    const html = renderPayload(buildWidgetPayload(accounts, [], { now }), opts);
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(esc(`"'&`)).toBe('&quot;&#39;&amp;');
  });

  it('compact mode drops the extra line', () => {
    const html = renderPayload(demoPayload(now), { ...opts, compact: true });
    expect(html).not.toContain('class="ex"');
  });

  it('hides pre-reset values when the cached payload is older than a reset', () => {
    const p = demoPayload(now);
    const pool = p.accounts.find((a) => a.label === 'OpenAI A')!.pools[0]!; // 5h, resets in 2.25h
    const later = new Date(now.getTime() + 3 * 3600_000);
    const lp = livePool(pool, later);
    expect(lp.remainingPercent).toBeNull();
    expect(lp.effectiveRemainingPercent).toBeNull();
    expect(lp.levelText).toBe('更新待ち');
    expect(livePool(pool, now).resetInSeconds).toBe(Math.round(2.25 * 3600));
    // A waiting account whose window has reset is shown as awaiting an update, not as still low.
    const b = liveAccount(p.accounts.find((a) => a.label === 'Anthropic B')!, new Date(now.getTime() + 3600_000));
    expect(b.awaiting).toBe(true);
    expect(b.usablePercent).toBeNull();
    const html = renderPayload(p, { ...opts, now: new Date(now.getTime() + 3600_000) });
    expect(html).toContain('リセット済み・更新待ち');
  });

  it('shows an error banner with cached data when offline', () => {
    const html = renderPayload(demoPayload(now), { ...opts, now: new Date(now.getTime() + 600_000), error: 'ネットワークエラー', fromCache: true });
    expect(html).toContain('banner warn');
    expect(html).toContain('ネットワークエラー');
    expect(html).toContain('10分前の保存データ');
  });

  it('empty state and footer', () => {
    expect(renderPayload(null, { ...opts, source: 'local' })).toContain('まだデータがありません');
    expect(footerText(demoPayload(now), { now, source: 'local', timeZone: TZ })).toBe('上段 5時間枠・下段 週間枠　ローカル・20:59 同期');
    expect(footerText(demoPayload(now), { now, source: 'cloud', view: 'dial', timeZone: TZ })).toBe('文字盤は今から12時間　クラウド・20:59 同期');
  });
});

describe('render (dial)', () => {
  it('draws arcs for 5-hour resets with the waiting ones emphasised', () => {
    const p = demoPayload(now);
    const model = buildDial(p.accounts, { now, timeZone: TZ });
    const svg = renderDialSvg(model, 150);
    expect(svg.match(/class="d-arc critical"/g)).toHaveLength(2);
    expect(svg.match(/class="d-arc good"/g)).toHaveLength(2);
    expect(svg).toContain('>21:36<');
    expect(svg).toContain('aria-label="5時間枠の回復の文字盤。Anthropic B が 21:36 に回復"');
  });

  it('lists upcoming resets beside the dial', () => {
    const html = renderPayload(demoPayload(now), { ...opts, view: 'dial' });
    expect(html).toContain('class="dialview"');
    const items = [...html.matchAll(/<li><span class="t[^"]*">([^<]+)<\/span><span class="nm">([^<]+)/g)].map((m) => `${m[1]} ${m[2]}`);
    expect(items).toEqual(['21:36 Anthropic B', '22:06 OpenAI B', '23:15 Anthropic A', '23:15 OpenAI A']);
  });
});

describe('notifications', () => {
  it('fires once per window below the threshold, re-arms after recovery', () => {
    const p1 = demoPayload(now);
    const r1 = evaluateNotifications(p1, { fired: {} }, 20);
    const keys = r1.notifications.map((n) => n.key).sort();
    expect(keys).toEqual(['b|codex.primary', 'd|session', 'd|weekly_all'].sort());
    const d = r1.notifications.find((n) => n.key === 'd|session')!;
    expect(d.title).toBe('Anthropic B: 5時間枠が残りわずか');
    expect(d.body).toBe('残り 6%。あと36分で回復します。');
    // same window again -> no repeat
    expect(evaluateNotifications(p1, r1.state, 20).notifications).toHaveLength(0);
    // recovered (new window, usage dropped) -> re-armed
    const accounts = demoAccounts(now);
    accounts[3]!.pools[0]!.usedPercent = 10;
    const r2 = evaluateNotifications(buildWidgetPayload(accounts, [], { now }), r1.state, 20);
    expect(r2.state.fired['d|session']).toBeUndefined();
  });

  it('ignores stale and unknown values', () => {
    const accounts = demoAccounts(now);
    for (const a of accounts) for (const p of a.pools) p.observedAt = '2026-11-29T08:00:00Z';
    expect(evaluateNotifications(buildWidgetPayload(accounts, [], { now }), { fired: {} }, 20).notifications).toHaveLength(0);
  });
});
