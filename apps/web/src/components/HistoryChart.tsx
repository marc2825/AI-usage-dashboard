'use client';

import { useEffect, useMemo, useRef, useState } from 'react';

export interface HistoryPoint {
  t: string;
  usedPercent: number | null;
  used: number | null;
  limit: number | null;
  remaining: number | null;
}

interface Pt {
  t: number;
  v: number;
}

function remainingPct(p: HistoryPoint): number | null {
  if (p.usedPercent !== null) return Math.max(0, Math.min(100, 100 - p.usedPercent));
  if (p.limit && p.remaining !== null) return Math.max(0, Math.min(100, (p.remaining / p.limit) * 100));
  if (p.limit && p.used !== null) return Math.max(0, Math.min(100, 100 - (p.used / p.limit) * 100));
  return null;
}

/**
 * Single-series line chart (remaining % over time, or remaining amount when only
 * absolute values exist). One axis only; crosshair + tooltip; table view toggle.
 * Measured values only — no projections are drawn.
 */
export function HistoryChart({ title, points, unit }: { title: string; points: HistoryPoint[]; unit: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const [table, setTable] = useState(false);
  const ref = useRef<SVGSVGElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(640);
  const { pts, isPct, maxV } = useMemo(() => {
    const pct = points.map((p) => ({ t: new Date(p.t).getTime(), v: remainingPct(p) }));
    const usePct = pct.some((p) => p.v !== null);
    const raw: Array<{ t: number; v: number | null }> = usePct ? pct : points.map((p) => ({ t: new Date(p.t).getTime(), v: p.remaining }));
    const clean = raw.filter((p): p is Pt => p.v !== null && Number.isFinite(p.v));
    const max = usePct ? 100 : Math.max(1, ...clean.map((p) => p.v)) * 1.1;
    return { pts: clean, isPct: usePct, maxV: max };
  }, [points]);
  const hasData = pts.length > 0;
  useEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const w = Math.round(entries[0]?.contentRect.width ?? 640);
      if (w > 0) setWidth(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [table, hasData]);

  // Drawn at the container's pixel width so text stays 11px at every size.
  const W = Math.max(280, width);
  const H = 180;
  const m = { l: 40, r: 12, t: 10, b: 24 };
  const iw = W - m.l - m.r;
  const ih = H - m.t - m.b;
  if (pts.length === 0) {
    return (
      <div className="muted" style={{ fontSize: 14, padding: '12px 0' }}>
        No history for {title} in this period.
      </div>
    );
  }
  const t0 = pts[0]!.t;
  const t1 = Math.max(pts[pts.length - 1]!.t, t0 + 60_000);
  const x = (t: number) => m.l + ((t - t0) / (t1 - t0)) * iw;
  const y = (v: number) => m.t + ih - (v / maxV) * ih;
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join(' ');
  const ticks = isPct ? [0, 25, 50, 75, 100] : [0, maxV / 2, maxV].map((v) => Math.round(v));
  const fmtV = (v: number) => (isPct ? `${Math.round(v)}%` : `${Math.round(v * 100) / 100}${unit === 'usd' ? ' USD' : ` ${unit}`}`);
  const fmtT = (t: number) => new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  const xTicks = [t0, t0 + (t1 - t0) / 2, t1];

  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const r = ref.current!.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * W;
    const t = t0 + ((px - m.l) / iw) * (t1 - t0);
    let best = 0;
    for (let i = 1; i < pts.length; i++) if (Math.abs(pts[i]!.t - t) < Math.abs(pts[best]!.t - t)) best = i;
    setHover(best);
  };
  const hp = hover !== null ? pts[hover] : null;

  return (
    <figure style={{ margin: 0 }}>
      <figcaption className="row" style={{ justifyContent: 'space-between', marginBottom: 4 }}>
        <span style={{ fontWeight: 600, fontSize: 14 }}>
          {title} <span className="faint" style={{ fontWeight: 400 }}>— {isPct ? 'remaining %' : 'remaining'}</span>
        </span>
        <button type="button" className="btn btn-ghost" style={{ fontSize: 12, minHeight: 28 }} onClick={() => setTable(!table)} aria-pressed={table}>
          {table ? 'Chart' : 'Table'}
        </button>
      </figcaption>
      {table ? (
        <div className="table-wrap" style={{ maxHeight: 260 }}>
          <table className="table">
            <thead>
              <tr>
                <th>Time</th>
                <th>{isPct ? 'Remaining' : 'Remaining amount'}</th>
              </tr>
            </thead>
            <tbody>
              {[...pts].reverse().map((p) => (
                <tr key={p.t}>
                  <td className="num">{fmtT(p.t)}</td>
                  <td className="num">{fmtV(p.v)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="chart" ref={box}>
          <svg ref={ref} width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${title}: ${pts.length} measurements from ${fmtT(t0)} to ${fmtT(t1)}`} onPointerMove={onMove} onPointerLeave={() => setHover(null)}>
            {ticks.map((v) => (
              <g key={v}>
                <line className="grid-line" x1={m.l} x2={W - m.r} y1={y(v)} y2={y(v)} />
                <text className="axis-text" x={m.l - 6} y={y(v) + 4} textAnchor="end">
                  {isPct ? `${v}%` : v}
                </text>
              </g>
            ))}
            {xTicks.map((t, i) => (
              <text key={i} className="axis-text" x={x(t)} y={H - 6} textAnchor={i === 0 ? 'start' : i === 2 ? 'end' : 'middle'}>
                {fmtT(t)}
              </text>
            ))}
            {pts.length > 1 && <path className="series" d={d} />}
            {pts.length === 1 && <circle className="marker" cx={x(pts[0]!.t)} cy={y(pts[0]!.v)} r={4} />}
            {hp && (
              <>
                <line className="crosshair" x1={x(hp.t)} x2={x(hp.t)} y1={m.t} y2={m.t + ih} />
                <circle className="marker" cx={x(hp.t)} cy={y(hp.v)} r={4.5} />
              </>
            )}
            <rect x={m.l} y={m.t} width={iw} height={ih} fill="transparent" />
          </svg>
          {hp && (
            <div className="tooltip" style={{ left: `${(x(hp.t) / W) * 100}%`, top: 0, transform: `translateX(${x(hp.t) > W * 0.7 ? '-105%' : '8px'})` }}>
              <strong className="num">{fmtV(hp.v)}</strong>
              <span className="muted">{fmtT(hp.t)}</span>
            </div>
          )}
        </div>
      )}
    </figure>
  );
}
