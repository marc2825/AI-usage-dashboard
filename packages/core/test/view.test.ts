import { describe, expect, it } from 'vitest';
import { buildWidgetPayload, deviceStateOf, type AccountInput } from '../src/view.js';

const now = new Date('2026-11-29T12:00:00Z');

function acct(partial: Partial<AccountInput> & { id: string }): AccountInput {
  return {
    provider: 'openai',
    label: partial.id,
    status: 'ok',
    pools: [],
    ...partial,
  };
}

const pool = (key: string, usedPercent: number | null, extra: Record<string, unknown> = {}) => ({
  key,
  label: key,
  unit: 'percent' as const,
  windowKind: 'rolling' as const,
  usedPercent,
  status: usedPercent === null ? ('unknown' as const) : ('ok' as const),
  observedAt: '2026-11-29T11:55:00Z',
  confidence: 'official' as const,
  ...extra,
});

describe('buildWidgetPayload', () => {
  it('keeps unknown separate from zero and computes levels', () => {
    const p = buildWidgetPayload(
      [acct({ id: 'a', pools: [pool('x', 100), pool('y', null), pool('z', 18)] })],
      [],
      { now },
    );
    const pools = p.accounts[0]!.pools;
    const byKey = Object.fromEntries(pools.map((q) => [q.key, q]));
    expect(byKey.x!.remainingPercent).toBe(0);
    expect(byKey.x!.level).toBe('critical');
    expect(byKey.x!.levelText).toBe('Exhausted');
    expect(byKey.y!.remainingPercent).toBeNull();
    expect(byKey.y!.level).toBe('unknown');
    expect(byKey.z!.remainingPercent).toBe(82);
    expect(byKey.z!.level).toBe('good');
  });

  it('hides pre-reset values when the window has reset since observation', () => {
    const p = buildWidgetPayload(
      [acct({ id: 'a', pools: [pool('s', 90, { observedAt: '2026-11-29T06:00:00Z', resetsAt: '2026-11-29T10:00:00Z' })] })],
      [],
      { now },
    );
    const s = p.accounts[0]!.pools[0]!;
    expect(s.freshness).toBe('reset_passed');
    expect(s.remainingPercent).toBeNull();
    expect(s.usedPercent).toBeNull();
    expect(s.level).toBe('unknown');
    expect(s.resetsAt).toBeNull();
  });

  it('marks old data as stale but still shows it', () => {
    const p = buildWidgetPayload(
      [acct({ id: 'a', pools: [pool('w', 40, { observedAt: '2026-11-29T08:00:00Z', resetsAt: '2026-12-01T00:00:00Z', windowKind: 'weekly' })] })],
      [],
      { now, staleAfterSeconds: 1800 },
    );
    const w = p.accounts[0]!.pools[0]!;
    expect(w.freshness).toBe('stale');
    expect(w.remainingPercent).toBe(60);
    expect(p.summary.stale).toBe(1);
  });

  it('sorts by priority (favorite, order), remaining and reset', () => {
    const accounts = [
      acct({ id: 'b', label: 'B', sortOrder: 2, pools: [pool('p', 10, { resetsAt: '2026-11-29T18:00:00Z' })] }),
      acct({ id: 'a', label: 'A', sortOrder: 1, pools: [pool('p', 95, { resetsAt: '2026-11-29T13:00:00Z' })] }),
      acct({ id: 'c', label: 'C', favorite: true, pools: [pool('p', 50)] }),
    ];
    expect(buildWidgetPayload(accounts, [], { now }).accounts.map((a) => a.id)).toEqual(['c', 'a', 'b']);
    expect(buildWidgetPayload(accounts, [], { now, sort: 'remaining' }).accounts.map((a) => a.id)).toEqual(['a', 'c', 'b']);
    expect(buildWidgetPayload(accounts, [], { now, sort: 'reset' }).accounts.map((a) => a.id)).toEqual(['a', 'b', 'c']);
  });

  it('filters hidden accounts, providers and applies limits', () => {
    const accounts = [
      acct({ id: 'a', pools: [pool('p1', 1), pool('p2', 2), pool('p3', 3)] }),
      acct({ id: 'h', hidden: true }),
      acct({ id: 'g', provider: 'google' }),
    ];
    const p = buildWidgetPayload(accounts, [], { now, provider: 'openai', poolsPerAccount: 2 });
    expect(p.accounts.map((a) => a.id)).toEqual(['a']);
    expect(p.accounts[0]!.pools).toHaveLength(2);
    expect(buildWidgetPayload(accounts, [], { now, includeHidden: true }).accounts).toHaveLength(3);
    expect(buildWidgetPayload(accounts, [], { now, limit: 1 }).accounts).toHaveLength(1);
  });

  it('counts accounts needing attention (errors or critical pools)', () => {
    const p = buildWidgetPayload(
      [acct({ id: 'ok', pools: [pool('p', 10)] }), acct({ id: 'err', status: 'auth_required' }), acct({ id: 'low', pools: [pool('p', 95)] })],
      [],
      { now },
    );
    expect(p.summary.attention).toBe(2);
    expect(p.accounts.find((a) => a.id === 'err')!.statusText).toBe('Sign-in required');
  });

  it('orders parent pools before child pools (e.g. weekly before Fable share)', () => {
    const p = buildWidgetPayload(
      [
        acct({
          id: 'a',
          pools: [
            pool('weekly_fable', 30, { windowKind: 'weekly', parentKey: 'weekly_all' }),
            pool('weekly_all', 20, { windowKind: 'weekly' }),
            pool('session', 5),
          ],
        }),
      ],
      [],
      { now },
    );
    expect(p.accounts[0]!.pools.map((x) => x.key)).toEqual(['session', 'weekly_all', 'weekly_fable']);
  });
});

describe('deviceStateOf', () => {
  it('derives online/late/offline/stopped/never', () => {
    expect(deviceStateOf({ id: '1', name: 'pc', lastSeenAt: '2026-11-29T11:55:00Z', intervalSeconds: 600 }, now)).toBe('online');
    expect(deviceStateOf({ id: '1', name: 'pc', lastSeenAt: '2026-11-29T09:00:00Z', intervalSeconds: 600 }, now)).toBe('late');
    expect(deviceStateOf({ id: '1', name: 'pc', lastSeenAt: '2026-11-28T09:00:00Z', intervalSeconds: 600 }, now)).toBe('offline');
    expect(deviceStateOf({ id: '1', name: 'pc', lastSeenAt: '2026-11-29T11:59:00Z', lifecycle: 'stopping' }, now)).toBe('stopped');
    expect(deviceStateOf({ id: '1', name: 'pc' }, now)).toBe('never');
  });
});
