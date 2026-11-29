import { buildWidgetPayload, maskEmail, type AccountInput, type WidgetPayload } from '@aiusage/core';
import { getAdapter } from './adapters/index.js';
import type { CollectorConfig } from './config.js';
import type { StoreFile } from './store.js';

export function sourceLabel(s: { adapter: string; detail?: string; method: string }): string {
  return s.detail ? `${s.adapter}:${s.detail}` : `${s.adapter}:${s.method}`;
}

export function storeToAccountInputs(config: CollectorConfig, store: StoreFile): AccountInput[] {
  return config.accounts
    .filter((a) => a.enabled)
    .map<AccountInput>((a, i) => {
      const st = store.accounts[a.id];
      const adapter = getAdapter(a.adapter);
      return {
        id: a.id,
        provider: st?.provider ?? adapter.provider ?? a.provider ?? 'other',
        service: st?.service ?? a.service ?? adapter.service,
        label: a.label,
        plan: st?.identity.plan ?? a.plan ?? null,
        sortOrder: i,
        status: st?.status ?? 'no_data',
        errorMessage: st?.error?.message ?? null,
        checkedAt: st?.checkedAt ?? null,
        emailMasked: maskEmail(st?.identity.email ?? null),
        deviceNames: [config.deviceName],
        pools: Object.values(st?.pools ?? {}).map((p) => ({ ...p, sourceLabel: sourceLabel(p.source) })),
      };
    });
}

export function localWidgetPayload(config: CollectorConfig, store: StoreFile, opts: Parameters<typeof buildWidgetPayload>[2] = {}): WidgetPayload {
  return buildWidgetPayload(
    storeToAccountInputs(config, store),
    [
      {
        id: config.cloud?.deviceId ?? 'local',
        name: config.deviceName,
        lastSeenAt: store.daemon?.running ? store.daemon.lastTickAt ?? null : null,
        intervalSeconds: 60,
        lifecycle: store.daemon?.running ? 'running' : 'stopping',
      },
    ],
    { staleAfterSeconds: config.staleAfterSeconds, ...opts },
  );
}
