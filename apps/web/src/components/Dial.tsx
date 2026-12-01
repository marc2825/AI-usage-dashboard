'use client';

import { useEffect, useRef, useState } from 'react';
import { buildDial, buildWeekStrip, type DialArc, type DialModel, type WeekStrip } from '@aiusage/core/dial';
import { formatDurationJa, formatPercent, weekdayJa } from '@aiusage/core/format';
import type { WidgetAccount } from '@aiusage/core/view';

function useWidth<T extends HTMLElement>(fallback: number) {
  const ref = useRef<T>(null);
  const [w, setW] = useState(fallback);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((e) => {
      const v = Math.round(e[0]?.contentRect.width ?? fallback);
      if (v > 0) setW(v);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [fallback]);
  return [ref, w] as const;
}

const rad = (deg: number) => (deg * Math.PI) / 180;

/** Rough text width for label layout (CJK ≈ 1em, Latin ≈ 0.56em). */
function textWidth(s: string, size: number): number {
  let w = 0;
  for (const ch of s) w += ch.codePointAt(0)! > 0x2e80 ? size : size * 0.56;
  return w;
}

function names(list: string[], max = 2): string {
  return list.length <= max ? list.join('・') : `${list.slice(0, max).join('・')} ほか${list.length - max}`;
}

/** 12-hour clock face: arcs run from the hand ("now") to each account's 5-hour reset. */
export function DialFace({ model, width }: { model: DialModel; width: number }) {
  const labels = width >= 520;
  const margin = labels ? 150 : 14;
  const R = Math.max(90, Math.min(205, (width - margin * 2) / 2));
  const cx = labels ? Math.max(R + 14, Math.min(width / 2, width - margin - R)) : width / 2;
  const top = 34;
  const cy = top + R;
  const H = cy + R + 34;
  const k = R / 190;
  const P = (r: number, deg: number): [number, number] => [cx + r * Math.sin(rad(deg)), cy - r * Math.cos(rad(deg))];
  const ringR = (ring: number) => R * (0.88 - ring * (0.3 / Math.max(1, model.rings - 1)));
  const nowH = model.now.hours + model.now.minutes / 60;
  const numerals = [3, 6, 9, 12].map((pos) => {
    const delta = (((pos - nowH) % 12) + 12) % 12;
    return { pos, text: String(Math.floor(nowH + delta + 1e-9) % 24) };
  });

  // Leader-line labels, nudged apart vertically on each side.
  type L = { x: number; y: number; anchor: 'start' | 'end'; t: string; s: string; crit: boolean; deg: number; inner: number };
  const ls: L[] = model.groups.map((g) => {
    const [x, y] = P(R + 24, g.deg);
    return { x, y, anchor: Math.sin(rad(g.deg)) >= -0.05 ? 'start' : 'end', t: g.clock, s: names(g.accounts), crit: g.critical, deg: g.deg, inner: ringR(g.innerRing) };
  });
  for (const side of ['start', 'end'] as const) {
    const items = ls.filter((l) => l.anchor === side).sort((a, b) => a.y - b.y);
    for (let i = 1; i < items.length; i++) if (items[i]!.y - items[i - 1]!.y < 40) items[i]!.y = items[i - 1]!.y + 40;
  }

  const center = model.next
    ? model.next.critical
      ? `あと${formatDurationJa(model.next.resetInSeconds)}で回復`
      : `次のリセット ${model.next.clock}`
    : '12時間以内のリセットなし';

  return (
    <svg width={width} height={H} viewBox={`0 0 ${width} ${H}`} role="img" aria-label={`5時間枠の回復時刻の文字盤。現在 ${model.now.hours}:${String(model.now.minutes).padStart(2, '0')}。${center}`}>
      <circle className="dial-face" cx={cx} cy={cy} r={R + 4 * k} />
      {Array.from({ length: 60 }, (_, i) => {
        const major = i % 5 === 0;
        if (!major && R < 120) return null;
        const [x1, y1] = P(R - (major ? 11 : 5) * k, i * 6);
        const [x2, y2] = P(R - k, i * 6);
        return <line key={i} className={`dial-tick${major ? ' major' : ''}`} x1={x1} y1={y1} x2={x2} y2={y2} strokeWidth={major ? 1.4 : 1} opacity={major ? 0.9 : 0.5} />;
      })}
      {R >= 120 &&
        numerals.map((n) => {
          const [x, y] = P(R * 0.45, n.pos * 30);
          return (
            <text key={n.pos} className="dial-num n" x={x} y={y + 4.5} textAnchor="middle">
              {n.text}
            </text>
          );
        })}
      {model.arcs.map((a) => {
        const r = ringR(a.ring);
        const [x0, y0] = P(r, a.startDeg);
        const [x1, y1] = P(r, a.endDeg);
        const sw = (a.critical ? 9 : 4) * Math.max(k, 0.5);
        return (
          <g key={`${a.accountId}:${a.poolKey}`}>
            <path
              className={`dial-arc ${a.critical ? 'critical' : a.level}`}
              d={`M${x0} ${y0}A${r} ${r} 0 ${a.sweepDeg > 180 ? 1 : 0} 1 ${x1} ${y1}`}
              strokeWidth={sw}
              opacity={a.critical ? 1 : 0.75}
            >
              <title>{`${a.account}: ${a.clock} にリセット（残り ${formatPercent(a.remainingPercent)}）`}</title>
            </path>
            <circle className="dial-end" cx={x1} cy={y1} r={(a.critical ? 6.5 : 4.5) * Math.max(k, 0.6)} strokeWidth={1.6} />
          </g>
        );
      })}
      {(() => {
        const [hx0, hy0] = P(R * 0.5, model.nowDeg);
        const [hx1, hy1] = P(R + 8 * k, model.nowDeg);
        const [nx, ny] = P(R + 20, model.nowDeg);
        return (
          <>
            <line className="dial-hand" x1={hx0} y1={hy0} x2={hx1} y2={hy1} strokeWidth={Math.max(1.6, 2 * k)} />
            {labels && (
              <text className="dial-now" x={nx} y={ny + 4} textAnchor={Math.sin(rad(model.nowDeg)) >= 0 ? 'start' : 'end'}>
                今
              </text>
            )}
          </>
        );
      })()}
      {labels &&
        ls.map((l) => {
          const [lx0, ly0] = P(l.inner + 9, l.deg);
          const [lx1, ly1] = P(R + 16, l.deg);
          return (
            <g key={l.t}>
              <polyline className="dial-lead" fill="none" points={`${lx0},${ly0} ${lx1},${ly1} ${l.x + (l.anchor === 'start' ? -4 : 4)},${l.y - 6}`} />
              <text className={`dial-t n${l.crit ? ' crit' : ''}`} x={l.x} y={l.y} textAnchor={l.anchor}>
                {l.t}
              </text>
              <text className="dial-s" x={l.x} y={l.y + 18} textAnchor={l.anchor}>
                {l.s}
              </text>
            </g>
          );
        })}
      <text className="dial-c1" x={cx} y={cy - 30 * k} textAnchor="middle">
        {weekdayJa(model.now.weekday)}曜日
      </text>
      <text className="dial-c2 n" x={cx} y={cy + 14 * k} textAnchor="middle" style={{ fontSize: 46 * k }}>
        {model.now.hours}:{String(model.now.minutes).padStart(2, '0')}
      </text>
      <text className="dial-c1" x={cx} y={cy + 38 * k} textAnchor="middle">
        {center}
      </text>
    </svg>
  );
}

/** Weekly-window resets on an 8-day strip; labels go to free lanes above/below the line. */
export function WeekStripView({ strip, width }: { strip: WeekStrip; width: number }) {
  const x0 = 4;
  const W = Math.max(280, width) - 8;
  const X = (pos: number) => x0 + pos * W;
  const lanesEnd: number[] = [];
  const placed = strip.marks.map((m) => {
    const t = `${m.account} ${formatPercent(m.remainingPercent)}`;
    const w = Math.max(textWidth(t, 12.5), textWidth(m.clock, 12)) + 10;
    const x = Math.min(Math.max(X(m.position), x0 + w / 2), x0 + W - w / 2);
    let lane = lanesEnd.findIndex((end) => end < x - w / 2);
    if (lane === -1) {
      lane = lanesEnd.length;
      lanesEnd.push(0);
    }
    lanesEnd[lane] = x + w / 2;
    return { m, t, x, lane };
  });
  const above = Math.ceil(lanesEnd.length / 2);
  const below = Math.floor(lanesEnd.length / 2);
  const y = 26 + Math.max(1, above) * 32 + 8;
  const H = y + 14 + below * 32 + 10;
  const dayW = W / strip.days.length;
  return (
    <svg width={width} height={H} viewBox={`0 0 ${width} ${H}`} role="img" aria-label={`週間枠の回復予定 ${strip.marks.length} 件`}>
      {strip.days.map((d, i) => (
        <g key={i}>
          <line className="wk-tick" x1={X(i / strip.days.length)} x2={X(i / strip.days.length)} y1={y - 6} y2={y + 6} strokeWidth={1.2} />
          {dayW > 28 && (
            <text className="wk-day" x={X(i / strip.days.length) + 6} y={14}>
              {d}
            </text>
          )}
        </g>
      ))}
      <line className="wk-tick" x1={X(1)} x2={X(1)} y1={y - 6} y2={y + 6} strokeWidth={1.2} />
      <line className="wk-base" x1={X(0)} x2={X(1)} y1={y} y2={y} />
      <line className="wk-now" x1={X(strip.nowPosition)} x2={X(strip.nowPosition)} y1={y - 16} y2={y + 16} strokeWidth={2} />
      {placed.map(({ m, t, x, lane }) => {
        const mx = X(m.position);
        const s = m.critical ? 7 : 5.5;
        const up = lane % 2 === 0;
        const depth = Math.floor(lane / 2);
        const ty = up ? y - 26 - depth * 32 : y + 30 + depth * 32;
        return (
          <g key={`${m.accountId}:${m.poolKey}`}>
            <path className={`wk-mark ${m.critical ? 'critical' : m.level}`} d={`M${mx} ${y - s}l${s} ${s}l${-s} ${s}l${-s} ${-s}z`}>
              <title>{`${m.account}: ${m.clock} に週間枠リセット`}</title>
            </path>
            <text className={`wk-t${m.critical ? ' crit' : ''}`} x={x} y={ty} textAnchor="middle">
              {t}
            </text>
            <text className="wk-s n" x={x} y={ty + 14} textAnchor="middle">
              {m.clock}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

interface Upcoming {
  key: string;
  clock: string;
  account: string;
  service: string;
  inSeconds: number;
  window: string;
  remaining: number | null;
  critical: boolean;
}

function upcoming(accounts: WidgetAccount[], arcs: DialArc[], week: WeekStrip): Upcoming[] {
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const out: Upcoming[] = arcs.map((a) => ({
    key: `${a.accountId}:${a.poolKey}`,
    clock: a.clock,
    account: a.account,
    service: byId.get(a.accountId)?.serviceName ?? a.providerName,
    inSeconds: a.resetInSeconds,
    window: '5時間枠',
    remaining: a.remainingPercent,
    critical: a.critical,
  }));
  // Accounts waiting on their weekly window are listed too (they are not on the 12-hour face).
  for (const m of week.marks.filter((x) => x.critical)) {
    out.push({
      key: `${m.accountId}:${m.poolKey}`,
      clock: m.clock,
      account: m.account,
      service: byId.get(m.accountId)?.serviceName ?? m.providerName,
      inSeconds: m.resetInSeconds,
      window: '週間枠',
      remaining: m.remainingPercent,
      critical: true,
    });
  }
  return out.sort((a, b) => Number(b.critical) - Number(a.critical) || a.inSeconds - b.inSeconds);
}

export function ClockView({ accounts, now }: { accounts: WidgetAccount[]; now: number }) {
  const [dialRef, dialW] = useWidth<HTMLDivElement>(520);
  const [weekRef, weekW] = useWidth<HTMLDivElement>(900);
  const date = new Date(now);
  const model = buildDial(accounts, { now: date, maxRings: 4 });
  const strip = buildWeekStrip(accounts, { now: date });
  const list = upcoming(accounts, [...model.arcs, ...model.overflow], strip);
  return (
    <div className="clock">
      <section aria-labelledby="dial-h">
        <h2 id="dial-h">5時間枠の回復（文字盤は今から12時間）</h2>
        <div className="dial-wrap" ref={dialRef}>
          <DialFace model={model} width={dialW} />
        </div>
      </section>
      <section aria-labelledby="up-h">
        <h2 id="up-h">これからの回復</h2>
        {list.length ? (
          <ul className="upcoming">
            {list.map((u) => (
              <li key={u.key}>
                <span className={`tm n${u.critical ? ' crit-t' : ''}`}>{u.clock}</span>
                <span className="nm">{u.account}</span>
                <span className="in">あと{formatDurationJa(u.inSeconds)}</span>
                <span className="sb">
                  {u.service}・{u.window} 残り <span className={`n${u.critical ? ' crit-t' : ''}`}>{formatPercent(u.remaining)}</span>
                  {u.critical ? '・回復待ち' : ''}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">直近の回復予定はありません。</p>
        )}
      </section>
      <section className="week" aria-labelledby="wk-h">
        <h2 id="wk-h">週間枠の回復</h2>
        <div ref={weekRef}>
          {strip.marks.length ? <WeekStripView strip={strip} width={weekW} /> : <p className="muted">8日以内の週間枠リセットはありません。</p>}
        </div>
      </section>
    </div>
  );
}
