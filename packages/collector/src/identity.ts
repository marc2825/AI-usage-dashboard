import { createHmac } from 'node:crypto';
import { maskEmail } from '@aiusage/core';
import type { AccountConfig, CollectorConfig } from './config.js';
import type { AccountState } from './store.js';

/**
 * Cross-device account fingerprint.
 * HMAC-SHA256(userSalt, "<provider>:<stable id>") — the raw identity never leaves the
 * device; the same account seen from several PCs yields the same fingerprint because
 * all devices of a user receive the same salt when they are linked.
 */
export function fingerprint(salt: string, provider: string, stableId: string): string {
  return createHmac('sha256', Buffer.from(salt, 'hex'))
    .update(`${provider}:${stableId.trim().toLowerCase()}`)
    .digest('hex')
    .slice(0, 32);
}

export interface ResolvedIdentity {
  fingerprint: string;
  identityKind: 'provider' | 'local';
  emailMasked: string | null;
  email: string | null;
}

export function resolveIdentity(config: CollectorConfig, account: AccountConfig, state: AccountState | undefined): ResolvedIdentity {
  const salt = config.cloud?.accountSalt ?? config.localSalt;
  const provider = state?.provider ?? account.provider ?? 'other';
  const stable = account.identity ?? state?.identity.stableId ?? null;
  const email = state?.identity.email ?? null;
  const share = account.shareEmail ?? 'masked';
  const fp = stable
    ? { fingerprint: fingerprint(salt, provider, stable), identityKind: 'provider' as const }
    : { fingerprint: fingerprint(salt, provider, `local:${config.localSalt}:${account.id}`), identityKind: 'local' as const };
  return {
    ...fp,
    emailMasked: share === 'none' ? null : maskEmail(email),
    email: share === 'full' ? email : null,
  };
}

/** Accounts whose identity resolves to the same provider identity (likely shared credentials). */
export function findDuplicateIdentities(config: CollectorConfig, states: Record<string, AccountState>): Array<{ ids: string[]; provider: string }> {
  const groups = new Map<string, string[]>();
  for (const a of config.accounts) {
    const st = states[a.id];
    const stable = a.identity ?? st?.identity.stableId;
    if (!stable || !st) continue;
    const k = `${st.provider}:${stable.toLowerCase()}`;
    groups.set(k, [...(groups.get(k) ?? []), a.id]);
  }
  return [...groups.entries()].filter(([, ids]) => ids.length > 1).map(([k, ids]) => ({ ids, provider: k.split(':')[0]! }));
}
