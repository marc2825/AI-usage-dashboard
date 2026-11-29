import { describe, expect, it } from 'vitest';
import {
  freshnessOf,
  levelOf,
  remainingAmountOf,
  remainingPercentOf,
  secondsUntil,
  usedPercentOf,
  windowKindFromSeconds,
  windowLabelFromSeconds,
} from '../src/quota.js';

describe('remaining/used percent', () => {
  it('distinguishes unknown (null) from zero', () => {
    expect(remainingPercentOf({})).toBeNull();
    expect(remainingPercentOf({ usedPercent: null })).toBeNull();
    expect(remainingPercentOf({ usedPercent: 100 })).toBe(0);
    expect(remainingPercentOf({ limit: 100, remaining: 0 })).toBe(0);
    expect(usedPercentOf({ used: 0, limit: 50 })).toBe(0);
  });

  it('derives from used/limit and remaining/limit', () => {
    expect(remainingPercentOf({ used: 25, limit: 100 })).toBe(75);
    expect(remainingPercentOf({ remaining: 30, limit: 120 })).toBe(25);
    expect(usedPercentOf({ remaining: 30, limit: 120 })).toBe(75);
  });

  it('does not divide by a zero/unknown limit', () => {
    expect(remainingPercentOf({ used: 5, limit: 0 })).toBeNull();
    expect(remainingPercentOf({ used: 5 })).toBeNull();
  });

  it('clamps overage to 0% remaining', () => {
    expect(remainingPercentOf({ usedPercent: 125 })).toBe(0);
  });

  it('handles unlimited', () => {
    expect(remainingPercentOf({ status: 'unlimited' })).toBe(100);
    expect(levelOf(100, undefined, true)).toBe('unlimited');
  });

  it('remaining amount', () => {
    expect(remainingAmountOf({ limit: 10, used: 4 })).toBe(6);
    expect(remainingAmountOf({ limit: 10, used: 14 })).toBe(0);
    expect(remainingAmountOf({ remaining: 3 })).toBe(3);
    expect(remainingAmountOf({ usedPercent: 40 })).toBeNull();
  });
});

describe('levels (default thresholds 50/20)', () => {
  it.each([
    [100, 'good'],
    [50, 'good'],
    [49.9, 'warn'],
    [20, 'warn'],
    [19.9, 'critical'],
    [0, 'critical'],
    [null, 'unknown'],
  ] as const)('%s -> %s', (pct, lvl) => {
    expect(levelOf(pct)).toBe(lvl);
  });

  it('supports custom thresholds', () => {
    expect(levelOf(60, { good: 70, warn: 30 })).toBe('warn');
  });
});

describe('freshness', () => {
  const now = new Date('2026-11-29T12:00:00Z');
  it('fresh vs stale', () => {
    expect(freshnessOf('2026-11-29T11:50:00Z', null, { now, staleAfterSeconds: 1800 })).toBe('fresh');
    expect(freshnessOf('2026-11-29T11:00:00Z', null, { now, staleAfterSeconds: 1800 })).toBe('stale');
  });
  it('reset_passed when the window reset after observation', () => {
    expect(freshnessOf('2026-11-29T09:00:00Z', '2026-11-29T11:00:00Z', { now, staleAfterSeconds: 1800 })).toBe('reset_passed');
  });
  it('a reset in the future does not affect freshness', () => {
    expect(freshnessOf('2026-11-29T11:59:00Z', '2026-11-29T15:00:00Z', { now, staleAfterSeconds: 1800 })).toBe('fresh');
  });
  it('unknown observedAt', () => {
    expect(freshnessOf(null, null, { now, staleAfterSeconds: 60 })).toBe('unknown');
  });
});

describe('windows', () => {
  it('labels and kinds', () => {
    expect(windowLabelFromSeconds(5 * 3600)).toBe('5h');
    expect(windowLabelFromSeconds(7 * 86400)).toBe('Weekly');
    expect(windowKindFromSeconds(7 * 86400)).toBe('weekly');
    expect(windowKindFromSeconds(5 * 3600)).toBe('rolling');
    expect(windowKindFromSeconds(30 * 86400)).toBe('monthly');
    expect(windowKindFromSeconds(null)).toBe('unknown');
  });
  it('secondsUntil', () => {
    const now = new Date('2026-11-29T12:00:00Z');
    expect(secondsUntil('2026-11-29T14:15:00Z', now)).toBe(8100);
    expect(secondsUntil('2026-11-29T11:00:00Z', now)).toBe(0);
    expect(secondsUntil(null, now)).toBeNull();
  });
});
