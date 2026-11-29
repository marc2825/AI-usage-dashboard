import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { formatAgo, formatDuration, formatPlan, maskEmail, textBar } from '../src/format';
import { redact, redactObject, safeErrorMessage } from '../src/redact';
import { SyncRequest } from '../src/model';

describe('format', () => {
  it('durations', () => {
    expect(formatDuration(8100)).toBe('2h 15m');
    expect(formatDuration(3 * 86400 + 4 * 3600)).toBe('3d 4h');
    expect(formatDuration(30)).toBe('<1m');
    expect(formatDuration(null)).toBe('—');
  });
  it('ago', () => {
    const now = new Date('2026-11-29T12:00:00Z');
    expect(formatAgo('2026-11-29T11:00:00Z', now)).toBe('1h ago');
    expect(formatAgo(null, now)).toBe('never');
  });
  it('text bar', () => {
    expect(textBar(82)).toBe('████████░░');
    expect(textBar(null)).toBe('··········');
  });
  it('formats plan ids', () => {
    expect(formatPlan('plus')).toBe('Plus');
    expect(formatPlan('prolite')).toBe('Pro Lite');
    expect(formatPlan('self_serve_business_prolite')).toBe('Self Serve Business Prolite');
    expect(formatPlan('AI Pro')).toBe('AI Pro');
    expect(formatPlan(null)).toBeNull();
  });
  it('masks emails', () => {
    expect(maskEmail('alice.smith@example.com')).toBe('a*****h@e*****e.com');
    expect(maskEmail('ab@x.io')).toBe('a*@x*.io');
    expect(maskEmail('not-an-email')).toBeNull();
    expect(maskEmail(null)).toBeNull();
  });
});

describe('redact', () => {
  it('removes tokens, keys, JWTs and emails', () => {
    const s = redact(
      'Authorization: Bearer abcdefghijklmnop token aiu_dev_ABCDEFGHIJKLMNOPQRST sk-ant-abcdefghijklmnopqrstu ' +
        'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N access_token=xyz123 user alice@example.com',
    );
    expect(s).not.toMatch(/abcdefghijklmnop/);
    expect(s).not.toMatch(/ABCDEFGHIJKLMNOPQRST/);
    expect(s).not.toMatch(/sk-ant-abc/);
    expect(s).not.toMatch(/eyJhbGciOiJIUzI1NiJ9\.eyJ/);
    expect(s).not.toMatch(/xyz123/);
    expect(s).not.toMatch(/alice@example\.com/);
  });
  it('redacts sensitive keys in objects', () => {
    expect(redactObject({ headers: { Authorization: 'Bearer x', other: 'ok' }, refresh_token: 'r' })).toEqual({
      headers: { Authorization: '***', other: 'ok' },
      refresh_token: '***',
    });
  });
  it('truncates long error messages', () => {
    expect(safeErrorMessage(new Error('x'.repeat(1000))).length).toBeLessThanOrEqual(300);
  });
});

describe('SyncRequest schema', () => {
  const base = () => ({
    batchId: randomUUID(),
    sentAt: '2026-11-29T12:00:00Z',
    collector: { version: '0.1.0', platform: 'win32' },
    intervalSeconds: 600,
    accounts: [
      {
        fingerprint: 'a'.repeat(32),
        identityKind: 'provider',
        provider: 'openai',
        label: 'OpenAI A',
        status: 'ok',
        checkedAt: '2026-11-29T12:00:00Z',
        pools: [
          {
            snapshotId: randomUUID(),
            key: 'codex.primary',
            label: '5h',
            unit: 'percent',
            windowKind: 'rolling',
            windowSeconds: 18000,
            usedPercent: 18,
            status: 'ok',
            resetsAt: '2026-11-29T14:00:00Z',
            observedAt: '2026-11-29T11:59:00Z',
            source: { adapter: 'codex', method: 'official_cli', detail: 'app-server' },
            confidence: 'official',
          },
        ],
      },
    ],
  });

  it('accepts a valid payload', () => {
    expect(SyncRequest.safeParse(base()).success).toBe(true);
  });

  it('rejects unknown fields such as credentials (strict schemas)', () => {
    const p = base() as Record<string, any>;
    p.accounts[0].accessToken = 'secret';
    expect(SyncRequest.safeParse(p).success).toBe(false);
    const q = base() as Record<string, any>;
    q.accounts[0].pools[0].prompt = 'hello';
    expect(SyncRequest.safeParse(q).success).toBe(false);
  });

  it('rejects negative numbers and invalid keys', () => {
    const p = base() as Record<string, any>;
    p.accounts[0].pools[0].used = -1;
    expect(SyncRequest.safeParse(p).success).toBe(false);
    const q = base() as Record<string, any>;
    q.accounts[0].pools[0].key = 'bad key with spaces';
    expect(SyncRequest.safeParse(q).success).toBe(false);
  });

  it('accepts explicit nulls for unknown values', () => {
    const p = base() as Record<string, any>;
    Object.assign(p.accounts[0].pools[0], { usedPercent: null, used: null, limit: null, status: 'unknown', resetsAt: null });
    expect(SyncRequest.safeParse(p).success).toBe(true);
  });
});
