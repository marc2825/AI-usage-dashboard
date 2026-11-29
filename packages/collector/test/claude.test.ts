import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { mapStatuslineRateLimits, mapUsageText, readClaudeIdentity } from '../src/adapters/claude.js';
import { parseClaudeUsageText } from '../src/adapters/claude-usage-text.js';
import { claudeDropPath, updateClaudeDrop } from '../src/bridge.js';
import { collectAccount } from '../src/collect.js';
import { installStatusLine, uninstallStatusLine } from '../src/install.js';
import { fakeProc, log, makeConfig, tempPaths } from './helpers.js';

const now = new Date('2026-11-29T12:00:00Z');

const statuslinePayload = (over: Record<string, unknown> = {}) => ({
  cwd: '/home/me/secret-project',
  session_id: 'abc123',
  transcript_path: '/home/me/.claude/projects/x/abc123.jsonl',
  version: '2.1.332',
  model: { id: 'claude-opus-5-5', display_name: 'Opus' },
  workspace: { current_dir: '/home/me/secret-project', project_dir: '/home/me/secret-project' },
  cost: { total_cost_usd: 1.2, total_api_duration_ms: 2300 },
  context_window: { total_output_tokens: 1000 },
  rate_limits: {
    five_hour: { used_percentage: 23.5, resets_at: 1795960800 },
    seven_day: { used_percentage: 41.2, resets_at: 1796400000 },
  },
  ...over,
});

describe('Claude Code status-line bridge', () => {
  it('stores only rate limits (no cwd, transcript or workspace)', () => {
    const paths = tempPaths();
    updateClaudeDrop(paths, '/home/me/.claude', statuslinePayload(), now);
    const raw = readFileSync(claudeDropPath(paths, '/home/me/.claude'), 'utf8');
    expect(raw).not.toContain('secret-project');
    expect(raw).not.toContain('transcript');
    expect(raw).not.toContain('abc123');
    expect(JSON.parse(raw).rateLimits.five_hour.used_percentage).toBe(23.5);
  });

  it('only refreshes the observation time when a new API response happened', () => {
    const paths = tempPaths();
    const d1 = updateClaudeDrop(paths, '/c', statuslinePayload(), now);
    const later = new Date(now.getTime() + 600_000);
    const d2 = updateClaudeDrop(paths, '/c', statuslinePayload(), later); // same counters → idle refresh
    expect(d2.rateLimitsAt).toBe(d1.rateLimitsAt);
    expect(d2.lastSeenAt).toBe(later.toISOString());
    const d3 = updateClaudeDrop(paths, '/c', statuslinePayload({ cost: { total_api_duration_ms: 5000 } }), later);
    expect(d3.rateLimitsAt).toBe(later.toISOString());
  });

  it('keeps the last known limits when a payload has none (new session before first response)', () => {
    const paths = tempPaths();
    updateClaudeDrop(paths, '/c', statuslinePayload(), now);
    const d = updateClaudeDrop(paths, '/c', statuslinePayload({ rate_limits: undefined, session_id: 'new' }), new Date(now.getTime() + 1000));
    expect(d.rateLimits?.five_hour?.used_percentage).toBe(23.5);
    expect(d.rateLimitsAt).toBe(now.toISOString());
  });

  it('maps to session/weekly/spend pools with official confidence', () => {
    const pools = mapStatuslineRateLimits(
      {
        five_hour: { used_percentage: 23.5, resets_at: 1795960800 },
        seven_day: { used_percentage: 41.2, resets_at: 1796400000 },
        spend_limit: { used_percentage: 62.8, resets_at: 1798000000, used_usd: 314.12, limit_usd: 500, period: 'monthly' },
        some_future_window: { used_percentage: 5, resets_at: null },
      },
      now.toISOString(),
      '2.1.332',
    );
    const k = Object.fromEntries(pools.map((p) => [p.key, p]));
    expect(k.session).toMatchObject({ usedPercent: 23.5, windowKind: 'rolling', windowSeconds: 18000, confidence: 'official' });
    expect(k.weekly_all).toMatchObject({ usedPercent: 41.2, windowKind: 'weekly' });
    expect(k.spend_limit).toMatchObject({ unit: 'usd', used: 314.12, limit: 500, windowKind: 'monthly' });
    expect(k.rl_some_future_window!.label).toBe('Some future window');
    expect(k.session!.sharedWith).toEqual(['claude.ai', 'claude-code', 'claude-desktop']);
  });

  it('collects from the drop for the configured CLAUDE_CONFIG_DIR and reads identity from .claude.json only', async () => {
    const paths = tempPaths();
    const dirA = join(paths.stateDir, 'claude-a');
    const dirB = join(paths.stateDir, 'claude-b');
    for (const [d, email, uuid] of [
      [dirA, 'a@example.com', 'uuid-a'],
      [dirB, 'b@example.com', 'uuid-b'],
    ] as const) {
      mkdirSync(d, { recursive: true });
      writeFileSync(join(d, '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: uuid, emailAddress: email }, projects: { '/x': { history: ['prompt'] } } }));
    }
    updateClaudeDrop(paths, dirA, statuslinePayload(), now);
    updateClaudeDrop(paths, dirB, statuslinePayload({ rate_limits: { five_hour: { used_percentage: 94, resets_at: 1795960800 } } }), now);
    const config = makeConfig(paths, [
      { id: 'anthropic-a', adapter: 'claude', label: 'A', options: { configDir: dirA } },
      { id: 'anthropic-b', adapter: 'claude', label: 'B', options: { configDir: dirB } },
    ]);
    const a = await collectAccount(config.accounts[0]!, { paths, config, log, now: () => now });
    const b = await collectAccount(config.accounts[1]!, { paths, config, log, now: () => now });
    expect(a.pools.session!.usedPercent).toBe(23.5);
    expect(b.pools.session!.usedPercent).toBe(94);
    expect(b.pools.weekly_all).toBeUndefined();
    expect(a.identity).toMatchObject({ stableId: 'uuid-a', email: 'a@example.com' });
    expect(b.identity).toMatchObject({ stableId: 'uuid-b' });
    expect(JSON.stringify(a)).not.toContain('prompt');
  });

  it('reports no_data with guidance when the bridge is not installed', async () => {
    const paths = tempPaths();
    const config = makeConfig(paths, [{ id: 'c', adapter: 'claude', label: 'C', options: { configDir: join(paths.stateDir, 'none') } }]);
    const st = await collectAccount(config.accounts[0]!, { paths, config, log, proc: fakeProc({}) });
    expect(st.status).toBe('no_data');
    expect(st.error?.message).toMatch(/install-statusline/);
  });

  it('readClaudeIdentity ignores files without oauthAccount', () => {
    const paths = tempPaths();
    mkdirSync(join(paths.stateDir, 'x'), { recursive: true });
    writeFileSync(join(paths.stateDir, 'x', '.claude.json'), '{"theme":"dark"}');
    expect(readClaudeIdentity(join(paths.stateDir, 'x'), { CLAUDE_CONFIG_DIR: 'x' })).toEqual({});
  });
});

describe('claude /usage text parser', () => {
  it('parses session, weekly, model-scoped weekly (incl. Fable) and usage credits', () => {
    const text = [
      '\u001B[1mSettings:\u001B[0m Status   Config   Usage (tab to cycle)',
      '',
      'Current session',
      '█████                                              12% used  (Resets 5am (Europe/Vienna))',
      'Current week (all models)',
      '25% used  (Resets Dec 2 at 12am (Europe/Vienna))',
      'Current week (Sonnet only)',
      '3% used (Resets Dec 2 at 12am (Europe/Vienna))',
      'Current week (Fable)',
      '48% used (Resets Dec 2 at 12am (Europe/Vienna))',
      'Usage credits',
      '$42 / $100 spent',
      'Account: user@example.com',
      'Org: Example Org',
    ].join('\n');
    const p = parseClaudeUsageText(text, now);
    expect(p.sections.map((s) => [s.key, s.usedPercent])).toEqual([
      ['session', 12],
      ['weekly_all', 25],
      ['weekly_sonnet', 3],
      ['weekly_fable', 48],
    ]);
    expect(p.sections[0]!.resetText).toBe('5am (Europe/Vienna)');
    // 5am Vienna (UTC+1 in winter) after 12:00Z → next day 04:00Z
    expect(p.sections[0]!.resetsAt).toBe('2026-11-30T04:00:00.000Z');
    expect(p.sections[1]!.resetsAt).toBe('2026-12-01T23:00:00.000Z');
    expect(p.credits).toEqual({ used: 42, limit: 100 });
    expect(p.email).toBe('user@example.com');
    expect(p.org).toBe('Example Org');
  });

  it('handles "remaining" wording and values on the following line', () => {
    const p = parseClaudeUsageText('Current session\n█ 2% used\nResets 3pm (Europe/Vienna)\nCurrent week (all models)\n40% remaining (Resets Nov 21)', now);
    expect(p.sections[0]).toMatchObject({ key: 'session', usedPercent: 2, resetText: '3pm (Europe/Vienna)' });
    expect(p.sections[1]).toMatchObject({ key: 'weekly_all', usedPercent: 60, resetText: 'Nov 21', resetsAt: null });
  });

  it('ignores non-USD credit lines rather than mis-reading them', () => {
    expect(parseClaudeUsageText('Current session\n1% used\nUsage credits\nCA$42 / CA$100 spent', now).credits).toBeNull();
  });

  it('maps model-scoped pools under the weekly parent pool', () => {
    const { pools } = mapUsageText('Current week (all models)\n10% used\nCurrent week (Fable)\n30% used', now);
    const fable = pools.find((p) => p.key === 'weekly_fable')!;
    expect(fable.parentKey).toBe('weekly_all');
    expect(fable.models).toEqual(['Fable']);
    expect(fable.confidence).toBe('official_unstable');
  });
});

describe('status-line installer', () => {
  it('wraps an existing command and restores it on uninstall', () => {
    const paths = tempPaths();
    const dir = join(paths.stateDir, 'claude');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ model: 'opus', statusLine: { type: 'command', command: '~/.claude/my "line".sh', padding: 1 } }));
    const r = installStatusLine('claude', { configDir: dir });
    expect(r.changed).toBe(true);
    const s = JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8'));
    expect(s.model).toBe('opus');
    expect(s.statusLine.padding).toBe(1);
    expect(s.statusLine.command).toMatch(/^aiusage claude statusline --wrap-b64 [A-Za-z0-9_-]+$/);
    expect(installStatusLine('claude', { configDir: dir }).changed).toBe(false);
    uninstallStatusLine('claude', { configDir: dir });
    expect(JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8')).statusLine.command).toBe('~/.claude/my "line".sh');
  });

  it('installs antigravity bridge keeping the built-in line', () => {
    const paths = tempPaths();
    const dir = join(paths.stateDir, 'agy');
    installStatusLine('antigravity', { configDir: dir });
    const s = JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8'));
    expect(s.statusLine).toMatchObject({ type: 'command', enabled: true, stack_with_default: true, command: 'aiusage antigravity statusline' });
  });
});
