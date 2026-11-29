/**
 * Parse human reset texts printed by CLIs, e.g.
 *   "5am (Europe/Vienna)", "11am", "3:30pm", "Dec 2 at 12am (Europe/Vienna)",
 *   "Dec 2, 3:59pm", "Nov 27"
 * into absolute ISO timestamps. Returns null when the time of day is unknown
 * (date-only texts) — callers keep the raw text instead of guessing.
 */

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

export function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Offset (ms) of `tz` at instant `utcMs`: localWallClock - utc. */
export function tzOffsetMs(utcMs: number, tz: string): number {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const parts = Object.fromEntries(dtf.formatToParts(new Date(utcMs)).map((p) => [p.type, p.value]));
  const asUtc = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour) % 24, Number(parts.minute), Number(parts.second));
  return asUtc - Math.floor(utcMs / 1000) * 1000;
}

/** Wall-clock time in `tz` -> UTC epoch ms (handles DST by refining twice). */
export function zonedToUtc(y: number, m: number, d: number, h: number, min: number, tz: string): number {
  const guess = Date.UTC(y, m, d, h, min);
  let ts = guess - tzOffsetMs(guess, tz);
  ts = guess - tzOffsetMs(ts, tz);
  return ts;
}

function wallParts(utcMs: number, tz: string) {
  const dtf = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric' });
  const p = Object.fromEntries(dtf.formatToParts(new Date(utcMs)).map((x) => [x.type, x.value]));
  return { y: Number(p.year), m: Number(p.month) - 1, d: Number(p.day) };
}

function parseClock(s: string): { h: number; min: number } | null {
  const m = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/i.exec(s.trim());
  if (!m) return null;
  let h = Number(m[1]);
  const min = m[2] ? Number(m[2]) : 0;
  const ap = m[3]?.toLowerCase();
  if (min > 59) return null;
  if (ap) {
    if (h < 1 || h > 12) return null;
    if (ap === 'am') h = h === 12 ? 0 : h;
    else h = h === 12 ? 12 : h + 12;
  } else if (h > 23) return null;
  return { h, min };
}

export function parseResetText(raw: string, now: Date, defaultTz?: string): string | null {
  let text = raw.trim().replace(/^resets?\s+/i, '').replace(/\s+/g, ' ');
  let tz = defaultTz && isValidTimeZone(defaultTz) ? defaultTz : Intl.DateTimeFormat().resolvedOptions().timeZone;
  const tzm = /\(([A-Za-z_]+(?:\/[A-Za-z0-9_+\-]+)+|UTC)\)\s*$/.exec(text);
  if (tzm) {
    if (isValidTimeZone(tzm[1]!)) tz = tzm[1]!;
    text = text.slice(0, tzm.index).trim();
  }
  text = text.replace(/[()]/g, '').trim();
  // "<Mon> <day>[,] [at] <clock>"
  const dm = /^([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:,?\s*(?:at\s+)?(.+))?$/.exec(text);
  if (dm) {
    const mi = MONTHS.indexOf(dm[1]!.slice(0, 3).toLowerCase());
    if (mi < 0) return null;
    const day = Number(dm[2]);
    if (!dm[3]) return null; // date-only: time of day unknown
    const c = parseClock(dm[3]);
    if (!c) return null;
    const nowWall = wallParts(now.getTime(), tz);
    let year = nowWall.y;
    let ts = zonedToUtc(year, mi, day, c.h, c.min, tz);
    // A reset is in the future; allow 1 day of slack for clock skew before rolling the year.
    if (ts < now.getTime() - 86400_000) ts = zonedToUtc(++year, mi, day, c.h, c.min, tz);
    return new Date(ts).toISOString();
  }
  // "<clock>" -> next occurrence
  const c = parseClock(text);
  if (c) {
    const w = wallParts(now.getTime(), tz);
    let ts = zonedToUtc(w.y, w.m, w.d, c.h, c.min, tz);
    if (ts <= now.getTime() - 60_000) {
      const next = wallParts(now.getTime() + 86400_000, tz);
      ts = zonedToUtc(next.y, next.m, next.d, c.h, c.min, tz);
    }
    return new Date(ts).toISOString();
  }
  return null;
}
