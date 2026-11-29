import { randomUUID } from 'node:crypto';

const iso = (minAgo: number, base = Date.now()) => new Date(base - minAgo * 60_000).toISOString();
const inH = (h: number) => new Date(Date.now() + h * 3600_000).toISOString();

function pool(key: string, label: string, usedPercent: number | null, opts: Record<string, unknown> = {}) {
  return {
    snapshotId: randomUUID(),
    key,
    label,
    unit: 'percent',
    windowKind: 'rolling',
    windowSeconds: 18000,
    usedPercent,
    status: usedPercent === null ? 'unknown' : 'ok',
    resetsAt: inH(2.25),
    observedAt: iso(2),
    source: { adapter: 'codex', method: 'official_cli', detail: 'app-server' },
    confidence: 'official',
    ...opts,
  };
}

const weekly = { windowKind: 'weekly', windowSeconds: 604800 };

/** Fictional demo accounts (no real data). */
export function demoAccounts(minutesAgo = 2) {
  const at = iso(minutesAgo);
  const claude = { source: { adapter: 'claude', method: 'official_output', detail: 'statusline' }, observedAt: at };
  return [
    { fingerprint: '1'.repeat(32), identityKind: 'provider', provider: 'openai', service: 'codex', label: 'OpenAI A', plan: 'plus', emailMasked: 'a***e@e*****e.com', status: 'ok', checkedAt: at, pools: [pool('codex.primary', '5h', 18, { observedAt: at }), pool('codex.secondary', 'Weekly', 58, { ...weekly, resetsAt: inH(70), observedAt: at }), { ...pool('codex.credits', 'Credits', null, { observedAt: at }), unit: 'credits', windowKind: 'none', windowSeconds: null, usedPercent: null, remaining: 112.5, status: 'ok', resetsAt: null }] },
    { fingerprint: '2'.repeat(32), identityKind: 'provider', provider: 'openai', service: 'codex', label: 'OpenAI B', plan: 'plus', emailMasked: 'b*b@e*****e.com', status: 'ok', checkedAt: at, pools: [pool('codex.primary', '5h', 85, { observedAt: at, resetsAt: inH(1.1) }), pool('codex.secondary', 'Weekly', 24, { ...weekly, resetsAt: inH(30), observedAt: at })] },
    { fingerprint: '3'.repeat(32), identityKind: 'provider', provider: 'anthropic', service: 'claude', label: 'Anthropic A', plan: 'Max', status: 'ok', checkedAt: at, pools: [pool('session', 'Session (5h)', 8, claude), pool('weekly_all', 'Weekly (all models)', 23, { ...weekly, ...claude, resetsAt: inH(90) })] },
    { fingerprint: '4'.repeat(32), identityKind: 'provider', provider: 'anthropic', service: 'claude', label: 'Anthropic B', plan: 'Max', status: 'ok', checkedAt: at, pools: [pool('session', 'Session (5h)', 94, { ...claude, resetsAt: inH(0.6) }), pool('weekly_all', 'Weekly (all models)', 81, { ...weekly, ...claude, resetsAt: inH(40) }), pool('weekly_fable', 'Weekly (Fable)', 30, { ...weekly, ...claude, parentKey: 'weekly_all', models: ['Fable'], resetsAt: inH(40), confidence: 'official_unstable' })] },
    { fingerprint: '5'.repeat(32), identityKind: 'provider', provider: 'google', service: 'antigravity', label: 'Google A', plan: 'AI Pro', status: 'ok', checkedAt: at, pools: [pool('antigravity.gemini_weekly', 'Gemini models weekly', 33, { ...weekly, resetsAt: inH(100), observedAt: at, source: { adapter: 'antigravity', method: 'official_output', detail: 'statusline' }, confidence: 'official_unstable' }), pool('antigravity.gemini_argon_weekly', 'Gemini 4 Argon weekly', 8, { ...weekly, resetsAt: inH(100), observedAt: at, source: { adapter: 'antigravity', method: 'official_output', detail: 'statusline' }, confidence: 'official_unstable' })] },
    { fingerprint: '6'.repeat(32), identityKind: 'provider', provider: 'xai', service: 'grok-build', label: 'xAI A', plan: 'SuperGrok', status: 'unsupported', error: { code: 'unsupported', message: 'This Grok CLI does not expose billing information' }, checkedAt: at, pools: [] },
  ];
}

export function syncPayload(accounts: unknown[], sentAt = new Date().toISOString()) {
  return { batchId: randomUUID(), sentAt, collector: { version: '0.1.0', platform: 'win32' }, intervalSeconds: 900, accounts };
}

/** A few older snapshots so history charts have something to draw. */
export function historyPayloads(): unknown[] {
  const out: unknown[] = [];
  for (let i = 12; i >= 1; i--) {
    const at = iso(i * 30 + 5);
    out.push(
      syncPayload([
        { fingerprint: '1'.repeat(32), identityKind: 'provider', provider: 'openai', service: 'codex', label: 'OpenAI A', status: 'ok', checkedAt: at, pools: [pool('codex.primary', '5h', Math.max(0, 18 - i * 1.4), { observedAt: at })] },
      ]),
    );
  }
  return out;
}
