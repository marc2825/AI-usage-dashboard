/**
 * Secret / PII redaction for logs and error messages.
 * Applied to every message that may leave the process (logs, sync payload errors).
 */

const PATTERNS: Array<[RegExp, string]> = [
  // Our own tokens
  [/\baiu_[a-z]{3}_[A-Za-z0-9_-]{8,}\b/g, 'aiu_***'],
  // Authorization headers / bearer tokens
  [/(authorization\s*[:=]\s*)(bearer\s+)?[^\s,;"']+/gi, '$1$2***'],
  [/\bbearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer ***'],
  // JWT-like
  [/\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\b/g, '***jwt***'],
  // Common API key shapes (OpenAI, Anthropic, Google, xAI, OpenRouter, GitHub)
  [/\bsk-(?:ant-|or-|proj-)?[A-Za-z0-9_-]{12,}\b/g, 'sk-***'],
  [/\bxai-[A-Za-z0-9_-]{12,}\b/g, 'xai-***'],
  [/\bAIza[0-9A-Za-z_-]{20,}\b/g, 'AIza***'],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, 'gh*_***'],
  [/\bya29\.[A-Za-z0-9._-]{10,}\b/g, 'ya29.***'],
  // key=value style secrets
  [/((?:access|refresh|id)_token|api[_-]?key|secret|password|cookie|session(?:_key|id)?)(["']?\s*[:=]\s*["']?)[^\s"',;&]+/gi, '$1$2***'],
  // Emails
  [/\b([A-Za-z0-9._%+-])[A-Za-z0-9._%+-]*@([A-Za-z0-9-])[A-Za-z0-9.-]*\.([A-Za-z]{2,})\b/g, '$1***@$2***.$3'],
];

export function redact(input: string): string {
  let out = input;
  for (const [re, rep] of PATTERNS) out = out.replace(re, rep);
  return out;
}

/** Redact and truncate an error message to a safe length. */
export function safeErrorMessage(err: unknown, max = 300): string {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : JSON.stringify(err);
  const s = redact(String(raw ?? 'unknown error')).replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

const SENSITIVE_KEYS = /^(authorization|cookie|set-cookie|token|access_?token|refresh_?token|id_?token|api_?key|password|secret|device_?token|session)$/i;

/** Deep-redact an object for structured logs. */
export function redactObject<T>(value: T, depth = 0): T {
  if (depth > 6) return '[depth]' as unknown as T;
  if (typeof value === 'string') return redact(value) as unknown as T;
  if (Array.isArray(value)) return value.map((v) => redactObject(v, depth + 1)) as unknown as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SENSITIVE_KEYS.test(k) ? '***' : redactObject(v, depth + 1);
    }
    return out as T;
  }
  return value;
}
