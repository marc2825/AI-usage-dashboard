/** Fictional demo data for browser previews and tests (no real accounts). */
import { buildWidgetPayload, type AccountInput } from '@aiusage/core/view';

export function demoAccounts(now: Date): AccountInput[] {
  const at = new Date(now.getTime() - 3 * 60_000).toISOString();
  const inH = (h: number) => new Date(now.getTime() + h * 3600_000).toISOString();
  const p = (key: string, label: string, usedPercent: number | null, windowKind: 'rolling' | 'weekly', resetH: number, extra: Partial<AccountInput['pools'][number]> = {}) => ({
    key,
    label,
    unit: 'percent' as const,
    windowKind,
    usedPercent,
    status: usedPercent === null ? ('unknown' as const) : ('ok' as const),
    resetsAt: inH(resetH),
    observedAt: at,
    confidence: 'official' as const,
    ...extra,
  });
  return [
    { id: 'a', provider: 'openai', service: 'codex', label: 'OpenAI A', plan: 'plus', status: 'ok', favorite: true, pools: [p('codex.primary', '5h', 18, 'rolling', 2.25), p('codex.secondary', 'Weekly', 58, 'weekly', 70)] },
    { id: 'b', provider: 'openai', service: 'codex', label: 'OpenAI B', plan: 'plus', status: 'ok', pools: [p('codex.primary', '5h', 85, 'rolling', 1.1), p('codex.secondary', 'Weekly', 24, 'weekly', 30)] },
    { id: 'c', provider: 'anthropic', service: 'claude', label: 'Anthropic A', plan: 'Max', status: 'ok', pools: [p('session', 'Session', 8, 'rolling', 2.2), p('weekly_all', 'Weekly', 23, 'weekly', 90)] },
    { id: 'd', provider: 'anthropic', service: 'claude', label: 'Anthropic B', plan: 'Max', status: 'ok', pools: [p('session', 'Session', 94, 'rolling', 0.6), p('weekly_all', 'Weekly', 81, 'weekly', 40), p('weekly_fable', 'Weekly (Fable)', 30, 'weekly', 40, { parentKey: 'weekly_all' })] },
    { id: 'e', provider: 'google', service: 'antigravity', label: 'Google A', plan: 'AI Pro', status: 'ok', pools: [p('antigravity.gemini_weekly', 'Gemini weekly', 33, 'weekly', 100)] },
    { id: 'f', provider: 'xai', service: 'grok-build', label: 'xAI A', plan: 'SuperGrok', status: 'unsupported', errorMessage: 'billing info not available', pools: [] },
  ];
}

export function demoPayload(now: Date) {
  return buildWidgetPayload(demoAccounts(now), [{ id: 'pc', name: 'Desktop-PC', lastSeenAt: new Date(now.getTime() - 60_000).toISOString(), intervalSeconds: 900 }], { now });
}
