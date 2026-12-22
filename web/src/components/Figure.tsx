import { useEffect, useState } from "react";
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

const fmtWith = (p: NonNullable<ReturnType<typeof parse>>, x: number) =>
  p.pre + new Intl.NumberFormat("en-US", { minimumFractionDigits: p.decimals, maximumFractionDigits: p.decimals, useGrouping: p.grouped }).format(x) + p.post;

export function Figure({ v, className, ms = 720 }: { v: string; className?: string; ms?: number }) {
  // `cur` remembers the value last given and where a roll starts from; `shown` holds the
  // in-between text while a roll runs and is null otherwise, so the real value shows.
  const [cur, setCur] = useState<{ v: string; start: number | null }>({ v: "", start: null });
  const [shown, setShown] = useState<string | null>(null);
  if (cur.v !== v) {
    const p = parse(v);
    const prev = cur.v === "" ? 0 : parse(cur.v)?.value ?? null;
    const roll = p !== null && prev !== null && prev !== p.value && !reducedMotion();
    setCur({ v, start: roll ? prev : null });
    setShown(roll ? fmtWith(p, prev) : null);
  }
  useEffect(() => {
    const p = parse(cur.v);
    if (cur.start === null || !p) return;
    const start = cur.start;
    let raf = 0;
    const t0 = performance.now();
    const tick = (now: number) => {
      const t = Math.min(1, (now - t0) / ms);
      if (t >= 1) { setShown(null); return; }
      setShown(fmtWith(p, start + (p.value - start) * ease(t)));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [cur, ms]);
  return (
    <span className={className}>
      <span className="sr">{v}</span>
      <span aria-hidden="true">{shown ?? v}</span>
    </span>
  );
}
