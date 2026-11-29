/** Formatting helpers shared by CLI, dashboard and widgets. */

/** "2h 15m", "3d 4h", "45m", "<1m". */
export function formatDuration(totalSeconds: number | null | undefined): string {
  if (totalSeconds === null || totalSeconds === undefined || !Number.isFinite(totalSeconds)) return '—';
  const s = Math.max(0, Math.round(totalSeconds));
  if (s < 60) return '<1m';
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return h > 0 ? `${d}d ${h}h` : `${d}d`;
  if (h > 0) return m > 0 ? `${h}h ${m}m` : `${h}h`;
  return `${m}m`;
}

/** "5m ago", "2h ago", "3d ago". */
export function formatAgo(from: string | Date | null | undefined, now: Date): string {
  if (!from) return 'never';
  const t = new Date(from).getTime();
  if (!Number.isFinite(t)) return 'never';
  const s = Math.round((now.getTime() - t) / 1000);
  if (s < 0) return 'just now';
  if (s < 45) return 'just now';
  return `${formatDuration(s)} ago`;
}

/** Percent with no decimals; null => "—". */
export function formatPercent(p: number | null | undefined): string {
  if (p === null || p === undefined || !Number.isFinite(p)) return '—';
  return `${Math.round(p)}%`;
}

/** Text progress bar, e.g. "████░░░░░░" for the CLI. null => "··········". */
export function textBar(percent: number | null | undefined, width = 10): string {
  if (percent === null || percent === undefined || !Number.isFinite(percent)) return '·'.repeat(width);
  const filled = Math.round((Math.min(100, Math.max(0, percent)) / 100) * width);
  return '█'.repeat(filled) + '░'.repeat(width - filled);
}

/** Compact number for credits/tokens: 1234 -> "1.2k". */
export function formatAmount(n: number | null | undefined, unit?: string): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  if (unit === 'usd') return `$${n.toFixed(n >= 100 ? 0 : 2)}`;
  const abs = Math.abs(n);
  let s: string;
  if (abs >= 1e9) s = `${(n / 1e9).toFixed(1)}B`;
  else if (abs >= 1e6) s = `${(n / 1e6).toFixed(1)}M`;
  else if (abs >= 1e4) s = `${(n / 1e3).toFixed(1)}k`;
  else s = Number.isInteger(n) ? String(n) : n.toFixed(2);
  return s;
}

/**
 * Mask an email address: "alice.smith@example.com" -> "a***h@e*****e.com".
 * Returns null for null/invalid input.
 */
export function maskEmail(email: string | null | undefined): string | null {
  if (!email) return null;
  const at = email.lastIndexOf('@');
  if (at <= 0 || at === email.length - 1) return null;
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  const dot = domain.lastIndexOf('.');
  const host = dot > 0 ? domain.slice(0, dot) : domain;
  const tld = dot > 0 ? domain.slice(dot) : '';
  const m = (s: string) => (s.length <= 2 ? `${s[0] ?? ''}*` : `${s[0]}${'*'.repeat(Math.min(5, s.length - 2))}${s[s.length - 1]}`);
  return `${m(local)}@${m(host)}${tld}`;
}

const PLAN_NAMES: Record<string, string> = {
  plus: 'Plus', pro: 'Pro', prolite: 'Pro Lite', promax: 'Pro Max', go: 'Go', free: 'Free', team: 'Team',
  business: 'Business', enterprise: 'Enterprise', edu: 'Edu', max: 'Max', ultra: 'Ultra',
};

/** "plus" -> "Plus", "self_serve_business_prolite" -> "Self Serve Business Prolite"; keeps already formatted names. */
export function formatPlan(plan: string | null | undefined): string | null {
  if (!plan) return null;
  const t = plan.trim();
  if (!t) return null;
  const known = PLAN_NAMES[t.toLowerCase()];
  if (known) return known;
  if (/[A-Z]/.test(t) || /\s/.test(t)) return t;
  return t.split(/[_-]+/).map((w) => (w ? w[0]!.toUpperCase() + w.slice(1) : w)).join(' ');
}
