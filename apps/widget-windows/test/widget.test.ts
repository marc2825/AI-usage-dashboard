import { describe, expect, it } from 'vitest';
import { buildWidgetPayload } from '@aiusage/core/view';
import { demoAccounts, demoPayload } from '../src/demo';
import { evaluateNotifications } from '../src/notify';
import { esc, footerText, livePool, renderPayload } from '../src/render';

const now = new Date('2026-11-29T12:00:00Z');

describe('render', () => {
  it('renders accounts grouped by provider with values and accessible meters', () => {
    const html = renderPayload(demoPayload(now), { now, compact: false, source: 'cloud' });
    expect(html).toContain('<h2 class="prov">OpenAI</h2>');
    expect(html).toContain('OpenAI A');
    expect(html).toContain('82%');
    expect(html).toContain('role="meter"');
    expect(html).toContain('Usage: unavailable'); // xAI without pools
    expect(html).toContain('Unsupported');
  });

  it('escapes untrusted labels', () => {
    const accounts = demoAccounts(now);
    accounts[0]!.label = '<img src=x onerror=alert(1)>';
    const html = renderPayload(buildWidgetPayload(accounts, [], { now }), { now, compact: false, source: 'cloud' });
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(esc(`"'&`)).toBe('&quot;&#39;&amp;');
  });

  it('compact mode limits pools and drops the detail line', () => {
    const html = renderPayload(demoPayload(now), { now, compact: true, source: 'cloud' });
    expect(html).not.toContain('pool-sub');
    expect(html.match(/class="pool"/g)!.length).toBeLessThanOrEqual(2 * 5);
  });

  it('hides pre-reset values when the cached payload is older than a reset', () => {
    const p = demoPayload(now).accounts[0]!.pools[0]!; // 5h, resets in 2.25h
    const later = new Date(now.getTime() + 3 * 3600_000);
    const lp = livePool(p, later);
    expect(lp.remainingPercent).toBeNull();
    expect(lp.levelText).toBe('Awaiting update');
    expect(livePool(p, now).resetInSeconds).toBe(Math.round(2.25 * 3600));
  });

  it('shows an error banner with cached data when offline', () => {
    const html = renderPayload(demoPayload(now), { now: new Date(now.getTime() + 600_000), compact: false, source: 'cloud', error: 'network error', fromCache: true });
    expect(html).toContain('banner warn');
    expect(html).toContain('network error');
    expect(html).toContain('showing data from');
  });

  it('empty state and footer', () => {
    expect(renderPayload(null, { now, compact: false, source: 'local' })).toContain('No data yet');
    expect(footerText(demoPayload(now), { now, source: 'local' })).toBe('Local · synced 1m ago');
  });
});

describe('notifications', () => {
  it('fires once per window below the threshold, re-arms after recovery', () => {
    const p1 = demoPayload(now);
    const r1 = evaluateNotifications(p1, { fired: {} }, 20);
    const keys = r1.notifications.map((n) => n.key).sort();
    expect(keys).toEqual(['b|codex.primary', 'd|session', 'd|weekly_all'].sort());
    expect(r1.notifications.find((n) => n.key === 'd|session')!.body).toMatch(/^6% remaining\. Resets in 36 min\.$/);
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
