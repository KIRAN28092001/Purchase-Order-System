import { useEffect, useRef } from "react";
import { reducedMotion } from "../lib/motion";

// The sign-in film: a 5-second loop of the three steps a PO goes through on site. No sound
// and no controls. It plays muted on a loop; with reduced motion it stays on the poster frame.
const src = (f: string) => import.meta.env.BASE_URL + "login/" + f;

export function LoginFilm() {
  const ref = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const v = ref.current;
    if (!v || reducedMotion()) return;
    v.play().catch(() => {});
  }, []);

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
        aria-hidden="true"
        tabIndex={-1}
      >
        <source src={src("procurement-loop.webm")} type="video/webm" />
        <source src={src("procurement-loop.mp4")} type="video/mp4" />
      </video>
    </div>
  );
}
