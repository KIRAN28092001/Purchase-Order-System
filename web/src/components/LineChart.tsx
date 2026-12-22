import { useLayoutEffect, useRef, useState } from "react";

// A line chart for money over months: one dollar axis, 2px lines, a legend with line keys,
// and a crosshair that snaps to the nearest month and lists every series. Keyboard: focus
// the chart and use the arrow keys. The page shows the same numbers in a table.
export type Series = { key: string; label: string; color: string; values: number[] };

const H = 260, PAD = { l: 56, r: 28, t: 12, b: 28 };

function niceMax(v: number) {
  if (v <= 0) return 1000;
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}
const tick = (v: number, max: number) =>
  v === 0 ? "$0" : max >= 10000 ? `$${(v / 1000).toLocaleString("en-US", { maximumFractionDigits: v % 1000 ? 1 : 0 })}K` : `$${v.toLocaleString("en-US")}`;
const full = (v: number) => `$${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export function LineChart({ labels, series, title }: { labels: string[]; series: Series[]; title: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(600);
  const [at, setAt] = useState<number | null>(null);
  useLayoutEffect(() => {
    const el = box.current; if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(280, e.contentRect.width)));
    ro.observe(el); return () => ro.disconnect();
  }, []);
  const n = labels.length;
  const min = Math.min(0, ...series.flatMap((s) => s.values));
  const max = niceMax(Math.max(0, ...series.flatMap((s) => s.values)));
  const lo = min < 0 ? -niceMax(-min) : 0;
  const pw = w - PAD.l - PAD.r, ph = H - PAD.t - PAD.b;
  const x = (i: number) => PAD.l + (n <= 1 ? pw / 2 : (i * pw) / (n - 1));
  const y = (v: number) => PAD.t + ph - ((v - lo) / (max - lo)) * ph;
  const ticks = Array.from({ length: 5 }, (_, k) => lo + ((max - lo) * k) / 4);
  const every = Math.max(1, Math.ceil(n / Math.floor(pw / 56)));
  const pick = (clientX: number) => {
    const r = box.current!.getBoundingClientRect();
    const i = n <= 1 ? 0 : Math.round(((clientX - r.left - PAD.l) / pw) * (n - 1));
    setAt(Math.min(n - 1, Math.max(0, i)));
  };
  const tipLeft = at == null ? 0 : Math.min(Math.max(x(at) + 12, 8), w - 210);

  return (
    <div className="lc">
      <div className="lc-legend" aria-hidden="true">
        {series.map((s) => <span key={s.key}><i style={{ background: s.color }} />{s.label}</span>)}
      </div>
      <div ref={box} className="lc-plot" tabIndex={0} role="img"
        aria-label={`${title}. ${series.map((s) => `${s.label} ${full(s.values[n - 1] || 0)}`).join(", ")} at ${labels[n - 1] || ""}. The table below lists every month.`}
        onPointerMove={(e) => pick(e.clientX)} onPointerLeave={() => setAt(null)} onBlur={() => setAt(null)}
        onKeyDown={(e) => {
          if (e.key === "ArrowRight") { setAt((a) => Math.min(n - 1, (a ?? -1) + 1)); e.preventDefault(); }
          if (e.key === "ArrowLeft") { setAt((a) => Math.max(0, (a ?? n) - 1)); e.preventDefault(); }
          if (e.key === "Escape") setAt(null);
        }}>
        <svg width={w} height={H} style={{ display: "block" }}>
          {ticks.map((t) => <g key={t}>
            <line x1={PAD.l} x2={w - PAD.r} y1={y(t)} y2={y(t)} stroke="#e8e0d3" strokeWidth={1} />
            <text x={PAD.l - 8} y={y(t) + 4} textAnchor="end" className="lc-ax">{tick(t, max)}</text>
          </g>)}
          {labels.map((l, i) => i % every === 0 || i === n - 1 ? <text key={l} x={x(i)} y={H - 8} textAnchor="middle" className="lc-ax">{l}</text> : null)}
          {at != null && <line x1={x(at)} x2={x(at)} y1={PAD.t} y2={PAD.t + ph} stroke="#a39584" strokeWidth={1} />}
          {series.map((s) => <polyline key={s.key} fill="none" stroke={s.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round"
            points={s.values.map((v, i) => `${x(i)},${y(v)}`).join(" ")} />)}
          {series.map((s) => {
            const i = at ?? n - 1;
            return n > 0 && <circle key={s.key} cx={x(i)} cy={y(s.values[i] || 0)} r={4} fill={s.color} stroke="#fff" strokeWidth={2} />;
          })}
        </svg>
        {at != null && <div className="lc-tip" style={{ left: tipLeft }}>
          <div className="lc-tip-h">{labels[at]}</div>
          {series.map((s) => <div key={s.key} className="lc-tip-r"><i style={{ background: s.color }} /><b className="num">{full(s.values[at] || 0)}</b><span>{s.label}</span></div>)}
        </div>}
      </div>
    </div>
  );
}
