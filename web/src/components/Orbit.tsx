import { useEffect, useRef, useState } from "react";
import { reducedMotion } from "../lib/motion";

// The sign-in backdrop. Desktops get the Three.js scene, loaded in its own chunk. Phones,
// and browsers without WebGL, get a lighter SVG orbit with the same idea.
function webgl() {
  try {
    const c = document.createElement("canvas");
    return !!(c.getContext("webgl2") || c.getContext("webgl"));
  } catch { return false; }
}

export function Orbit() {
  const ref = useRef<HTMLCanvasElement>(null);
  const [mode] = useState<"3d" | "svg">(() => (window.innerWidth >= 760 && webgl() ? "3d" : "svg"));
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (mode !== "3d" || !ref.current) return;
    let stop: (() => void) | null = null;
    let live = true;
    const light = (navigator.hardwareConcurrency || 8) <= 4 || window.devicePixelRatio > 2.5;
    // Building the scene is one burst of work. Start it once the browser is idle and the
    // person isn't typing, so it never lands in the middle of a keystroke.
    let timer = 0, started = false;
    const begin = () => {
      if (started || !live) return;
      started = true;
      window.removeEventListener("keydown", onKey, true);
      import("./orbit-scene").then(({ mountOrbit }) => {
        if (live && ref.current) stop = mountOrbit(ref.current, { still: reducedMotion(), light });
      }).catch(() => live && setFailed(true));
    };
    const idle = window.requestIdleCallback ?? ((f: () => void) => window.setTimeout(f, 300));
    const schedule = (ms: number) => { window.clearTimeout(timer); timer = window.setTimeout(() => idle(begin, { timeout: 1000 }), ms); };
    const onKey = () => schedule(1500);
    window.addEventListener("keydown", onKey, true);
    schedule(250);
    return () => { live = false; window.clearTimeout(timer); window.removeEventListener("keydown", onKey, true); stop?.(); };
  }, [mode]);
  if (mode === "svg" || failed) return <OrbitSvg />;
  return <canvas ref={ref} className="orbit" aria-hidden="true" />;
}

// Glyphs for the SVG orbit: a PO, a truck, a package, an invoice, a payment, steel.
const GLYPHS: Record<string, React.ReactNode> = {
  po: <path d="M-5 -7h7l3 3v11h-10z M-2 -2h5 M-2 1h5 M-2 4h3" />,
  truck: <path d="M-8 -4h9v7h-9z M1 -1h4l3 3v1h-7 M-5 5.5a1.4 1.4 0 1 0 .1 0 M4 5.5a1.4 1.4 0 1 0 .1 0" />,
  box: <path d="M-6 -3l6 -3 6 3v7l-6 3 -6 -3z M-6 -3l6 3 6 -3 M0 0v7" />,
  invoice: <path d="M-5 -7h10v14l-2.5 -1.5 -2.5 1.5 -2.5 -1.5 -2.5 1.5z M-2 -3h4 M-2 0h4" />,
  pay: <path d="M-7 -4h14v8h-14z M0 -1.5a1.5 1.5 0 1 0 .1 0" />,
  beam: <path d="M-7 -4h14 M-7 4h14 M0 -4v8" />,
};
const RINGS = [
  { rx: 150, ry: 70, items: ["po", "box", "pay"], dur: 26 },
  { rx: 230, ry: 110, items: ["truck", "invoice", "box"], dur: 38 },
  { rx: 310, ry: 150, items: ["beam", "po", "invoice", "pay"], dur: 52 },
];
function OrbitSvg() {
  const still = reducedMotion();
  return (
    <svg className="orbit-svg" viewBox="-400 -300 800 600" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <defs>
        <radialGradient id="og" cx="0" cy="0" r="1" gradientUnits="userSpaceOnUse" gradientTransform="translate(0 0) scale(260)">
          <stop offset="0" stopColor="#1d3a6b" stopOpacity=".55" /><stop offset="1" stopColor="#060b15" stopOpacity="0" />
        </radialGradient>
      </defs>
      <circle r="260" fill="url(#og)" />
      <g transform="rotate(-12)">
        {RINGS.map((r, i) => {
          const d = `M ${-r.rx} 0 A ${r.rx} ${r.ry} 0 1 0 ${r.rx} 0 A ${r.rx} ${r.ry} 0 1 0 ${-r.rx} 0`;
          return (
            <g key={i}>
              <path className={i === 1 ? "ring dash" : "ring"} d={d} />
              {r.items.map((g, k) => (
                <g key={k} className="node" transform={still ? `translate(${-Math.cos((k / r.items.length) * 6.283) * r.rx} ${Math.sin((k / r.items.length) * 6.283) * r.ry})` : undefined}>
                  {!still && <animateMotion dur={`${r.dur}s`} begin={`${-(r.dur / r.items.length) * k}s`} repeatCount="indefinite" path={d} calcMode="spline" keyPoints="0;0.5;1" keyTimes="0;0.42;1" keySplines=".4 0 .6 1;.4 0 .6 1" />}
                  <rect x="-13" y="-13" width="26" height="26" rx="7" />
                  {GLYPHS[g]}
                </g>))}
            </g>);
        })}
        <g>
          <rect x="-18" y="-46" width="36" height="66" rx="3" fill="#11203a" stroke="rgba(150,178,224,.4)" />
          {[...Array(5)].map((_, i) => <path key={i} d={`M-18 ${-34 + i * 12}h36`} stroke="rgba(150,178,224,.25)" />)}
          <path d="M-18 -46h36" stroke="#c9a462" strokeWidth="2" />
        </g>
      </g>
    </svg>
  );
}
