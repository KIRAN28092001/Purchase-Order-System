import { useEffect, useRef, useState } from "react";
import { reducedMotion } from "../lib/motion";

// The sign-in film: a 5-second loop of the three steps a PO goes through on site. No sound.
// It plays muted on a loop, starts paused with reduced motion, and can always be paused.
const STAGES = [
  { label: "Approve the PO", until: 1.5 },
  { label: "Vendor loads the flatbed", until: 2.9 },
  { label: "Forklift unload on site", until: Infinity },
];
const src = (f: string) => import.meta.env.BASE_URL + "login/" + f;

export function LoginFilm() {
  const ref = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const [stage, setStage] = useState(0);

  useEffect(() => {
    const v = ref.current;
    if (!v || reducedMotion()) return;
    v.play().catch(() => setPlaying(false));
  }, []);

  const toggle = () => {
    const v = ref.current;
    if (!v) return;
    if (v.paused) v.play().catch(() => {}); else v.pause();
  };

  return (
    <div className="mca-loop">
      <video
        ref={ref}
        className="mca-loop-canvas"
        muted
        loop
        playsInline
        preload="auto"
        poster={src("procurement-loop.jpg")}
        aria-label="A purchase order is signed at a desk, the vendor loads a flatbed truck with lumber and steel, and a forklift unloads it on site."
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onTimeUpdate={(e) => {
          const t = e.currentTarget.currentTime;
          setStage(STAGES.findIndex((s) => t < s.until));
        }}
      >
        <source src={src("procurement-loop.webm")} type="video/webm" />
        <source src={src("procurement-loop.mp4")} type="video/mp4" />
      </video>
      <div className="mca-loop-bar">
        <button type="button" onClick={toggle} className="mca-loop-btn">{playing ? "Pause" : "Play"}</button>
        <ol className="film-stages">
          {STAGES.map((s, i) => <li key={s.label} className={i === stage ? "on" : undefined}>{s.label}</li>)}
        </ol>
      </div>
    </div>
  );
}
