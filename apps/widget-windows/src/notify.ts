/**
 * Low-remaining notifications with hysteresis: notify once when a fresh pool drops
 * below the threshold, re-arm only after it recovers (threshold + 5) or its reset
 * time changes (new window). Pure and persisted by the caller.
 */
import type { WidgetPayload } from '@aiusage/core/view';
import { formatDurationJa } from '@aiusage/core/format';

export interface NotifyState {
  /** key = accountId|poolKey -> resetsAt (or '') of the window we already notified for */
  fired: Record<string, string>;
}

export interface Notification {
  key: string;
  title: string;
  body: string;
}

export function evaluateNotifications(payload: WidgetPayload, state: NotifyState, threshold: number): { notifications: Notification[]; state: NotifyState } {
  const fired = { ...state.fired };
  const out: Notification[] = [];
  for (const a of payload.accounts) {
    for (const p of a.pools) {
      const key = `${a.id}|${p.key}`;
      const pct = p.effectiveRemainingPercent;
      // A nested pool capped by its parent repeats the parent's alert; skip it.
      if (pct === null || p.freshness !== 'fresh' || p.limitedBy) continue;
      const windowId = p.resetsAt ?? '';
      if (pct < threshold) {
        if (fired[key] === undefined || fired[key] !== windowId) {
          fired[key] = windowId;
          const when = p.resetInSeconds !== null ? `あと${formatDurationJa(p.resetInSeconds)}で回復します。` : '';
          out.push({ key, title: `${a.label}: ${p.name}が残りわずか`, body: `残り ${Math.round(pct)}%。${when}` });
        }
      } else if (pct >= threshold + 5 && fired[key] !== undefined) {
        delete fired[key];
      }
    }
  }
  return { notifications: out, state: { fired } };
}
