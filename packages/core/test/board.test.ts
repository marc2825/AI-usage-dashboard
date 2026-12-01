import { describe, expect, it } from 'vitest';
import { buildDial, buildWeekStrip } from '../src/dial';
import { formatAgoJa, formatClock, formatDurationJa, localParts } from '../src/format';
import { buildWidgetPayload, poolDisplayName, type AccountInput, type PoolInput } from '../src/view';

// Tue 2026-12-01 14:02 in Tokyo (UTC+9).
const now = new Date('2026-12-01T05:02:00Z');
const TZ = 'Asia/Tokyo';
const at = (minutes: number) => new Date(now.getTime() + minutes * 60_000).toISOString();

const five = (usedPercent: number | null, resetMin: number, extra: Partial<PoolInput> = {}): PoolInput => ({
  key: 'session',
  label: 'Session (5h)',
  unit: 'percent',
  windowKind: 'rolling',
  windowSeconds: 5 * 3600,
  usedPercent,
  status: usedPercent === null ? 'unknown' : 'ok',
  resetsAt: at(resetMin),
  observedAt: at(-3),
  confidence: 'official',
  ...extra,
});

const week = (usedPercent: number | null, resetMin: number, extra: Partial<PoolInput> = {}): PoolInput => ({
  key: 'weekly_all',
  label: 'Weekly (all models)',
  unit: 'percent',
  windowKind: 'weekly',
  windowSeconds: 7 * 86400,
  usedPercent,
  status: usedPercent === null ? 'unknown' : 'ok',
  resetsAt: at(resetMin),
  observedAt: at(-3),
  confidence: 'official',
  ...extra,
});

const acct = (id: string, pools: PoolInput[], extra: Partial<AccountInput> = {}): AccountInput => ({
  id,
  provider: 'anthropic',
  service: 'claude',
  label: id,
  status: 'ok',
  pools,
  ...extra,
});

describe('effective remaining and slots', () => {
  it('caps a nested pool by its parent and says which limit binds', () => {
    const p = buildWidgetPayload(
      [
        acct('a', [
          five(94, 36),
          week(81, 3000),
          week(20, 3000, { key: 'weekly_fable', label: 'Weekly (Fable)', parentKey: 'weekly_all', models: ['Fable'] }),
        ]),
      ],
      [],
      { now },
    );
    const a = p.accounts[0]!;
    const fable = a.pools.find((x) => x.key === 'weekly_fable')!;
    expect(fable.remainingPercent).toBe(80);
    expect(fable.effectiveRemainingPercent).toBe(19);
    expect(fable.limitedBy).toBe('週間枠');
    expect(fable.level).toBe('critical');
    expect(fable.slot).toBe('other');
    expect(fable.name).toBe('Fable');
    expect(a.slots).toEqual({ short: 'session', weekly: 'weekly_all' });
  });

  it('shows the tighter of two candidate pools in a column and moves the other to "other"', () => {
    const p = buildWidgetPayload([acct('a', [week(30, 3000), week(70, 4000, { key: 'weekly_b', label: 'Weekly' })])], [], { now });
    const a = p.accounts[0]!;
    expect(a.slots.weekly).toBe('weekly_b');
    expect(a.pools.find((x) => x.key === 'weekly_all')!.slot).toBe('other');
  });

  it('keeps model-specific and non-percent pools out of the columns', () => {
    const p = buildWidgetPayload(
      [
        acct('a', [
          five(10, 60, { key: 'spark.primary', label: 'Spark 5h', models: ['Spark'] }),
          { key: 'credits', label: 'Credits', unit: 'credits', windowKind: 'none', remaining: 112.5, status: 'ok', observedAt: at(-3), confidence: 'official' },
        ]),
      ],
      [],
      { now },
    );
    const a = p.accounts[0]!;
    expect(a.slots).toEqual({ short: null, weekly: null });
    expect(a.pools.map((x) => x.name)).toEqual(['Spark（5時間）', 'クレジット']);
  });
});

describe('categories and board order', () => {
  const accounts = [
    acct('plenty', [five(8, 135), week(23, 6000)]),
    acct('low5h', [five(94, 36), week(81, 2400)]),
    acct('lowweek', [five(10, 200), week(95, 900)]),
    acct('mid', [week(33, 5000)]),
    acct('none', [], { status: 'unsupported', provider: 'xai' }),
    acct('soon', [five(85, 66), week(24, 4000)]),
  ];
  const p = buildWidgetPayload(accounts, [], { now, sort: 'board' });
  const byId = Object.fromEntries(p.accounts.map((a) => [a.id, a]));

  it('classifies by the tightest window', () => {
    expect(byId.plenty!.category).toBe('available');
    expect(byId.plenty!.usablePercent).toBe(77);
    expect(byId.low5h!.category).toBe('waiting');
    expect(byId.low5h!.bindingKey).toBe('session');
    expect(byId.lowweek!.category).toBe('waiting');
    expect(byId.lowweek!.bindingKey).toBe('weekly_all');
    expect(byId.none!.category).toBe('unavailable');
    expect(p.summary).toMatchObject({ available: 2, waiting: 3, unavailable: 1 });
  });

  it('keeps an account whose windows reset since the last sync out of "unavailable"', () => {
    const q = buildWidgetPayload([acct('r', [five(40, -10, { observedAt: at(-60) })])], [], { now });
    expect(q.accounts[0]!.category).toBe('available');
    expect(q.accounts[0]!.usablePercent).toBeNull();
    expect(q.accounts[0]!.pools[0]!.freshness).toBe('reset_passed');
  });

  it('points "next reset" at the window being waited for', () => {
    expect(byId.low5h!.nextReset).toMatchObject({ key: 'session', resetInSeconds: 36 * 60 });
    expect(byId.lowweek!.nextReset).toMatchObject({ key: 'weekly_all', slot: 'weekly', resetInSeconds: 900 * 60 });
    expect(byId.plenty!.nextReset).toMatchObject({ key: 'session' });
  });

  it('orders available by usable %, waiting by recovery time, unavailable last', () => {
    expect(p.accounts.map((a) => a.id)).toEqual(['plenty', 'mid', 'low5h', 'soon', 'lowweek', 'none']);
  });
});

describe('Japanese time formatting', () => {
  it('formats durations and ages', () => {
    expect(formatDurationJa(36 * 60)).toBe('36分');
    expect(formatDurationJa(66 * 60)).toBe('1時間6分');
    expect(formatDurationJa(2 * 86400 + 3 * 3600 + 50)).toBe('2日3時間');
    expect(formatDurationJa(20)).toBe('1分未満');
    expect(formatDurationJa(null)).toBe('—');
    expect(formatAgoJa(at(-2), now)).toBe('2分前');
    expect(formatAgoJa(at(0), now)).toBe('たった今');
    expect(formatAgoJa(null, now)).toBe('未取得');
  });

  it('formats clock times relative to today in a given zone', () => {
    expect(localParts(now, TZ)).toMatchObject({ hours: 14, minutes: 2, weekday: 2 });
    expect(formatClock(at(36), now, TZ)).toBe('14:38');
    expect(formatClock(at(4 * 1440 - 842 + 1080), now, TZ)).toBe('土 18:00');
    expect(formatClock(at(10 * 1440), now, TZ)).toBe('12/11 14:02');
    expect(formatClock(at(10 * 60), now, TZ)).toBe('水 0:02');
  });
});

describe('dial and week strip', () => {
  const accounts = buildWidgetPayload(
    [
      acct('A', [five(8, 135), week(23, 5 * 1440)]),
      acct('B', [five(94, 36), week(81, 2 * 1440)]),
      acct('C', [five(85, 66), week(24, 1440)]),
      acct('D', [five(18, 135), week(10, 9 * 1440)]),
      acct('far', [five(50, 13 * 60)]),
      acct('E', [five(5, 300)]),
    ],
    [],
    { now, sort: 'board' },
  ).accounts;

  it('places 5-hour resets on a 12-hour face, waiting accounts first', () => {
    const d = buildDial(accounts, { now, timeZone: TZ, maxRings: 4 });
    expect(d.nowDeg).toBeCloseTo(61, 5); // 2:02 → 61°
    expect(d.arcs.map((a) => a.account)).toEqual(['B', 'C', 'D', 'A']);
    expect(d.overflow.map((a) => a.account)).toEqual(['E']);
    const b = d.arcs[0]!;
    expect(b.ring).toBe(0);
    expect(b.critical).toBe(true);
    expect(b.sweepDeg).toBeCloseTo(18, 5);
    expect(b.clock).toBe('14:38');
    expect(d.next?.account).toBe('B');
    const g = d.groups.find((x) => x.clock === '16:17')!;
    expect(g.accounts).toEqual(['D', 'A']);
    expect(g.innerRing).toBe(3);
  });

  it('places weekly resets on an 8-day strip from local midnight', () => {
    const w = buildWeekStrip(accounts, { now, timeZone: TZ });
    expect(w.days).toEqual(['火', '水', '木', '金', '土', '日', '月', '火']);
    expect(w.nowPosition).toBeCloseTo((14 * 60 + 2) / (8 * 1440), 6);
    expect(w.marks.map((m) => m.account)).toEqual(['C', 'B', 'A']);
    expect(w.marks[0]!.clock).toBe('水 14:02');
  });
});

describe('poolDisplayName', () => {
  it('translates common labels and keeps unknown ones', () => {
    expect(poolDisplayName('Session (5h)')).toBe('5時間枠');
    expect(poolDisplayName('Weekly (all models)')).toBe('週間枠');
    expect(poolDisplayName('Weekly')).toBe('週間枠');
    expect(poolDisplayName('5h')).toBe('5時間枠');
    expect(poolDisplayName('Weekly (Fable)')).toBe('Fable');
    expect(poolDisplayName('Usage credits')).toBe('クレジット');
    expect(poolDisplayName('Gemini 3 Pro')).toBe('Gemini 3 Pro');
  });
});
