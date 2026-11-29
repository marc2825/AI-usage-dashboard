import type { AdapterId } from '../config.js';
import { antigravityAdapter } from './antigravity.js';
import { claudeAdapter } from './claude.js';
import { codexAdapter } from './codex.js';
import { codexbarAdapter } from './codexbar.js';
import { grokAdapter } from './grok.js';
import { manualAdapter } from './manual.js';
import { openrouterAdapter } from './openrouter.js';
import type { Adapter } from './types.js';

export const ADAPTERS: Record<AdapterId, Adapter> = {
  codex: codexAdapter,
  claude: claudeAdapter,
  antigravity: antigravityAdapter,
  grok: grokAdapter,
  manual: manualAdapter,
  codexbar: codexbarAdapter,
  openrouter: openrouterAdapter,
};

export function getAdapter(id: AdapterId): Adapter {
  const a = ADAPTERS[id];
  if (!a) throw new Error(`Unknown adapter: ${id}`);
  return a;
}

export type { Adapter } from './types.js';
