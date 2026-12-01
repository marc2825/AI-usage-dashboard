/**
 * Clock-dial and week-strip models: where each account's next reset falls on a
 * 12-hour clock face (short windows) and on an 8-day strip (weekly windows).
 * Pure geometry in degrees/fractions; each surface draws it its own way.
 */
import { formatClock, localParts, weekdayJa, type LocalParts } from './format';
import type { Level } from './quota';
import type { WidgetAccount, WidgetPool } from './view';

const TWELVE_HOURS = 12 * 3600;

export interface DialArc {
  accountId: string;
  account: string;
  providerName: string;
  service: string | null;
  poolKey: string;
  remainingPercent: number | null;
  level: Level;
  /** The account is waiting for this reset (its tightest window is low). */
  critical: boolean;
  resetsAt: string;
  resetInSeconds: number;
  /** "14:38" in the dial's time zone. */
  clock: string;
  /** Clockwise from 12 o'clock. */
  startDeg: number;
  /** 0 < sweep ≤ 360. endDeg = startDeg + sweepDeg (may exceed 360). */
  sweepDeg: number;
  endDeg: number;
  /** 0 = outermost ring. */
  ring: number;
}

export interface DialGroup {
  /** Angle of the reset(s) in this group. */
  deg: number;
  clock: string;
  resetInSeconds: number;
  accounts: string[];
  critical: boolean;
  /** Innermost ring used by the group (for leader lines). */
  innerRing: number;
}

export interface DialModel {
  now: LocalParts;
  nowDeg: number;
  rings: number;
  arcs: DialArc[];
  groups: DialGroup[];
  /** Arcs that had no ring left (shown in lists only). */
  overflow: DialArc[];
  /** Soonest reset an account is waiting for, else the soonest reset. */
  next: DialArc | null;
}

export interface DialOptions {
  now?: Date;
  /** IANA zone; defaults to the runtime's local zone. */
  timeZone?: string;
  /** Number of concentric rings available (default 4). */
  maxRings?: number;
}

const clockDeg = (p: LocalParts) => (((p.hours % 12) * 60 + p.minutes) / 720) * 360;

function shortPool(a: WidgetAccount): WidgetPool | null {
  return a.slots.short ? a.pools.find((p) => p.key === a.slots.short) ?? null : null;
}

function weeklyPool(a: WidgetAccount): WidgetPool | null {
  return a.slots.weekly ? a.pools.find((p) => p.key === a.slots.weekly) ?? null : null;
}

/** Arcs from "now" to each account's short-window reset within the next 12 hours. */
export function buildDial(accounts: WidgetAccount[], opts: DialOptions = {}): DialModel {
  const now = opts.now ?? new Date();
  const maxRings = Math.max(1, opts.maxRings ?? 4);
  const local = localParts(now, opts.timeZone);
  // Minute resolution keeps the hand aligned with the printed clock times.
  const nowDeg = clockDeg(local);
  const candidates: Omit<DialArc, 'ring'>[] = [];
  for (const a of accounts) {
    if (a.category === 'unavailable') continue;
    const p = shortPool(a);
    if (!p || !p.resetsAt || p.resetInSeconds === null || p.resetInSeconds <= 0 || p.resetInSeconds > TWELVE_HOURS) continue;
    const sweepDeg = Math.max(0.5, (p.resetInSeconds / TWELVE_HOURS) * 360);
    candidates.push({
      accountId: a.id,
      account: a.label,
      providerName: a.providerName,
      service: a.service,
      poolKey: p.key,
      remainingPercent: p.effectiveRemainingPercent,
      level: p.level,
      critical: a.category === 'waiting' && a.bindingKey === p.key,
      resetsAt: p.resetsAt,
      resetInSeconds: p.resetInSeconds,
      clock: formatClock(p.resetsAt, now, opts.timeZone),
      startDeg: nowDeg,
      sweepDeg,
      endDeg: nowDeg + sweepDeg,
    });
  }
  // Waiting accounts first so they always get a ring, then soonest first.
  candidates.sort((x, y) => Number(y.critical) - Number(x.critical) || x.resetInSeconds - y.resetInSeconds);
  const placed = candidates.slice(0, maxRings);
  const overflow = candidates.slice(maxRings).map((c) => ({ ...c, ring: -1 }));
  // Outermost ring = soonest reset, so short arcs stay readable at the rim.
  placed.sort((x, y) => x.resetInSeconds - y.resetInSeconds);
  const arcs: DialArc[] = placed.map((c, ring) => ({ ...c, ring }));

  const groups: DialGroup[] = [];
  for (const arc of arcs) {
    const g = groups.find((x) => x.clock === arc.clock);
    if (g) {
      g.accounts.push(arc.account);
      g.critical ||= arc.critical;
      g.innerRing = Math.max(g.innerRing, arc.ring);
    } else {
      groups.push({ deg: arc.endDeg % 360, clock: arc.clock, resetInSeconds: arc.resetInSeconds, accounts: [arc.account], critical: arc.critical, innerRing: arc.ring });
    }
  }
  const all = [...arcs, ...overflow];
  const waiting = all.filter((x) => x.critical).sort((x, y) => x.resetInSeconds - y.resetInSeconds)[0];
  const soonest = [...all].sort((x, y) => x.resetInSeconds - y.resetInSeconds)[0];
  return { now: local, nowDeg, rings: maxRings, arcs, groups, overflow, next: waiting ?? soonest ?? null };
}

export interface WeekMark {
  accountId: string;
  account: string;
  providerName: string;
  poolKey: string;
  remainingPercent: number | null;
  level: Level;
  critical: boolean;
  resetsAt: string;
  resetInSeconds: number;
  /** "土 18:00". */
  clock: string;
  /** 0..1 along the strip. */
  position: number;
}

export interface WeekStrip {
  /** Day labels, starting with today (8 days, today .. today+7). */
  days: string[];
  nowPosition: number;
  marks: WeekMark[];
}

const STRIP_DAYS = 8;

/** Weekly-window resets on an 8-day strip starting at local midnight today. */
export function buildWeekStrip(accounts: WidgetAccount[], opts: Omit<DialOptions, 'maxRings'> = {}): WeekStrip {
  const now = opts.now ?? new Date();
  const local = localParts(now, opts.timeZone);
  const span = STRIP_DAYS * 86400;
  const sinceMidnight = local.hours * 3600 + local.minutes * 60;
  const marks: WeekMark[] = [];
  for (const a of accounts) {
    if (a.category === 'unavailable') continue;
    const p = weeklyPool(a);
    if (!p || !p.resetsAt || p.resetInSeconds === null) continue;
    const pos = (sinceMidnight + p.resetInSeconds) / span;
    if (pos > 1) continue;
    marks.push({
      accountId: a.id,
      account: a.label,
      providerName: a.providerName,
      poolKey: p.key,
      remainingPercent: p.effectiveRemainingPercent,
      level: p.level,
      critical: a.category === 'waiting' && a.bindingKey === p.key,
      resetsAt: p.resetsAt,
      resetInSeconds: p.resetInSeconds,
      clock: formatClock(p.resetsAt, now, opts.timeZone),
      position: pos,
    });
  }
  marks.sort((x, y) => x.position - y.position);
  return {
    days: Array.from({ length: STRIP_DAYS }, (_, i) => weekdayJa(local.weekday + i)),
    nowPosition: sinceMidnight / span,
    marks,
  };
}
