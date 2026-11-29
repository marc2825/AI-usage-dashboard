/**
 * Parser for the text printed by the official `claude /usage` command.
 * Model-scoped weekly lines are parsed generically ("Current week (<X> only)"),
 * so new models (e.g. Fable) appear without code changes.
 */
import { parseResetText } from '../timeparse.js';
import { slug } from './types.js';

export interface ParsedUsageSection {
  key: string;
  label: string;
  kind: 'session' | 'weekly' | 'weekly_model';
  model?: string;
  usedPercent: number | null;
  resetText: string | null;
  resetsAt: string | null;
}

export interface ParsedUsage {
  sections: ParsedUsageSection[];
  credits: { used: number; limit: number } | null;
  email: string | null;
  org: string | null;
  plan: string | null;
}

// eslint-disable-next-line no-control-regex
const ANSI = /\u001B\[[0-9;?]*[ -/]*[@-~]|\u001B\][^\u0007]*\u0007|\u001B[@-Z\\-_]/g;

export function stripAnsi(s: string): string {
  return s.replace(ANSI, '').replace(/\r/g, '');
}

const PCT = /(\d{1,3}(?:\.\d+)?)\s*%\s*(used|remaining|left)/i;

function extractReset(line: string): string | null {
  const i = line.search(/\bResets?\b/i);
  if (i < 0) return null;
  let t = line.slice(i).replace(/^Resets?\s*/i, '').trim();
  // Balance parentheses: "(Resets 5am (Europe/Vienna))" -> "5am (Europe/Vienna)"
  let open = 0;
  let out = '';
  for (const ch of t) {
    if (ch === '(') open++;
    if (ch === ')') {
      if (open === 0) break;
      open--;
    }
    out += ch;
  }
  t = out.trim();
  return t || null;
}

export function parseClaudeUsageText(raw: string, now: Date): ParsedUsage {
  const lines = stripAnsi(raw)
    .split('\n')
    .map((l) => l.replace(/[█▉▊▋▌▍▎▏░▒▓■□]+/g, ' ').replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  const sections: ParsedUsageSection[] = [];
  let credits: ParsedUsage['credits'] = null;
  let email: string | null = null;
  let org: string | null = null;
  let plan: string | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    let header: Omit<ParsedUsageSection, 'usedPercent' | 'resetText' | 'resetsAt'> | null = null;
    if (/^current session\b/i.test(line)) {
      header = { key: 'session', label: 'Session (5h)', kind: 'session' };
    } else {
      const wm = /^current week(?:\s*\(([^)]+)\))?/i.exec(line);
      if (wm) {
        const inner = (wm[1] ?? '').trim();
        if (!inner || /^all models?$/i.test(inner)) header = { key: 'weekly_all', label: 'Weekly (all models)', kind: 'weekly' };
        else {
          const model = inner.replace(/\s+only$/i, '').trim();
          header = { key: `weekly_${slug(model)}`, label: `Weekly (${model})`, kind: 'weekly_model', model };
        }
      }
    }
    if (header) {
      let usedPercent: number | null = null;
      let resetText: string | null = null;
      // Values are on the same line or within the next few lines (until the next header).
      for (let j = i; j < Math.min(lines.length, i + 4); j++) {
        const l = lines[j]!;
        if (j > i && (/^current (session|week)\b/i.test(l) || /^usage credits\b/i.test(l))) break;
        const pm = PCT.exec(l);
        if (pm && usedPercent === null) {
          const v = Number(pm[1]);
          usedPercent = /used/i.test(pm[2]!) ? v : 100 - v;
        }
        if (!resetText) resetText = extractReset(l);
      }
      if (usedPercent !== null && !sections.some((s) => s.key === header!.key)) {
        sections.push({
          ...header,
          usedPercent: Math.max(0, usedPercent),
          resetText,
          resetsAt: resetText ? parseResetText(resetText, now) : null,
        });
      }
      continue;
    }
    if (/^(usage credits|extra usage)\b/i.test(line)) {
      for (let j = i; j < Math.min(lines.length, i + 3); j++) {
        const cm = /(^|\s)\$([\d,]+(?:\.\d+)?)\s*\/\s*\$([\d,]+(?:\.\d+)?)\s*spent/i.exec(lines[j]!);
        if (cm) {
          credits = { used: Number(cm[2]!.replace(/,/g, '')), limit: Number(cm[3]!.replace(/,/g, '')) };
          break;
        }
      }
      continue;
    }
    const am = /^account:\s*(\S+@\S+)/i.exec(line);
    if (am) email = am[1]!;
    const om = /^org(?:anization)?:\s*(.+)$/i.exec(line);
    if (om) org = om[1]!.trim();
    const plm = /^plan:\s*(.+)$/i.exec(line);
    if (plm) plan = plm[1]!.trim();
  }
  return { sections, credits, email, org, plan };
}
