import type { ProviderId } from './model';

export interface ProviderInfo {
  id: ProviderId;
  name: string;
  /** Accent color for UI badges (not used to convey state). */
  color: string;
  /** Official page where a user can check usage manually. */
  usageUrl?: string;
  services: Record<string, { name: string; usageUrl?: string }>;
}

export const PROVIDERS: Record<ProviderId, ProviderInfo> = {
  openai: {
    id: 'openai',
    name: 'OpenAI',
    color: '#10a37f',
    usageUrl: 'https://chatgpt.com/codex/settings/usage',
    services: {
      codex: { name: 'Codex', usageUrl: 'https://chatgpt.com/codex/settings/usage' },
      chatgpt: { name: 'ChatGPT', usageUrl: 'https://chatgpt.com/' },
      api: { name: 'OpenAI API', usageUrl: 'https://platform.openai.com/usage' },
    },
  },
  anthropic: {
    id: 'anthropic',
    name: 'Anthropic',
    color: '#d97757',
    usageUrl: 'https://claude.ai/settings/usage',
    services: {
      claude: { name: 'Claude', usageUrl: 'https://claude.ai/settings/usage' },
      'claude-code': { name: 'Claude Code', usageUrl: 'https://claude.ai/settings/usage' },
      api: { name: 'Claude API', usageUrl: 'https://platform.claude.com/usage' },
    },
  },
  google: {
    id: 'google',
    name: 'Google',
    color: '#4285f4',
    usageUrl: 'https://gemini.google.com/usage',
    services: {
      gemini: { name: 'Gemini', usageUrl: 'https://gemini.google.com/usage' },
      antigravity: { name: 'Antigravity' },
      'gemini-cli': { name: 'Gemini CLI' },
      'google-one': { name: 'Google AI credits', usageUrl: 'https://one.google.com/ai/activity' },
    },
  },
  xai: {
    id: 'xai',
    name: 'xAI',
    color: '#6b7280',
    usageUrl: 'https://grok.com/',
    services: {
      grok: { name: 'Grok' },
      'grok-build': { name: 'Grok Build' },
    },
  },
  openrouter: {
    id: 'openrouter',
    name: 'OpenRouter',
    color: '#6467f2',
    usageUrl: 'https://openrouter.ai/settings/credits',
    services: { api: { name: 'OpenRouter' } },
  },
  github: { id: 'github', name: 'GitHub', color: '#8250df', services: { copilot: { name: 'Copilot' } } },
  cursor: { id: 'cursor', name: 'Cursor', color: '#0ea5e9', services: { cursor: { name: 'Cursor' } } },
  other: { id: 'other', name: 'Other', color: '#64748b', services: {} },
};

export const PROVIDER_ORDER: ProviderId[] = ['openai', 'anthropic', 'google', 'xai', 'openrouter', 'github', 'cursor', 'other'];

export function providerName(id: string): string {
  return (PROVIDERS as Record<string, ProviderInfo>)[id]?.name ?? id;
}

/** "Codex", "Claude", … or the provider name when the service is unknown. */
export function serviceName(provider: string, service?: string | null): string {
  const p = (PROVIDERS as Record<string, ProviderInfo>)[provider];
  if (!p) return service ?? provider;
  return (service && p.services[service]?.name) || (service ?? p.name);
}

export function usageUrlFor(provider: string, service?: string | null): string | undefined {
  const p = (PROVIDERS as Record<string, ProviderInfo>)[provider];
  if (!p) return undefined;
  return (service && p.services[service]?.usageUrl) || p.usageUrl;
}
