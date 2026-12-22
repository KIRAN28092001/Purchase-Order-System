import { useEffect, useRef, useState } from "react";
import { reducedMotion } from "../lib/motion";

// A financial figure that rolls up to its value when it first appears or when it changes.
// The value given is always the confirmed one from the database. The roll is decoration:
// screen readers get the exact value, the roll lasts well under a second, and the last frame
// is the original text exactly, so rounding in the animation can never stick.
const NUM = /-?[\d,]+(?:\.\d+)?/;

function parse(text: string) {
  const m = text.match(NUM);
  if (!m) return null;
  const raw = m[0];
  const decimals = raw.includes(".") ? raw.split(".")[1].length : 0;
  const value = Number(raw.replace(/,/g, ""));
  if (!Number.isFinite(value)) return null;
  return { value, decimals, grouped: raw.includes(",") || Math.abs(value) >= 1000, pre: text.slice(0, m.index), post: text.slice((m.index ?? 0) + raw.length) };
}

const ease = (t: number) => 1 - Math.pow(1 - t, 4);

export function Figure({ v, className, ms = 720 }: { v: string; className?: string; ms?: number }) {
  const [shown, setShown] = useState(v);
  const from = useRef<number | null>(null);
  useEffect(() => {
    const p = parse(v);
    if (!p || reducedMotion()) { setShown(v); from.current = p?.value ?? null; return; }
    const start = from.current ?? 0;
    from.current = p.value;
    if (start === p.value) { setShown(v); return; }
    const fmt = new Intl.NumberFormat("en-US", { minimumFractionDigits: p.decimals, maximumFractionDigits: p.decimals, useGrouping: p.grouped });
    let raf = 0;
    const t0 = performance.now();
    const tick = (now: number) => {
      const t = Math.min(1, (now - t0) / ms);
      if (t >= 1) { setShown(v); return; }
      const x = start + (p.value - start) * ease(t);
      setShown(p.pre + fmt.format(x) + p.post);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [v, ms]);
  return (
    <span className={className}>
      <span className="sr">{v}</span>
      <span aria-hidden="true">{shown}</span>
    </span>
  );
}
