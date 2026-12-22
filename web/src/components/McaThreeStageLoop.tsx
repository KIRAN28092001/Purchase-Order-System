import React, { useEffect, useRef, useState } from "react";
import gsap from "gsap";

// The three-stage procurement loop on the sign-in screen: a PO is approved, the vendor loads
// a flatbed, and the project manager unloads it with a forklift. Drawn on a 2D canvas and
// timed with GSAP.
//
// Changes from the supplied version, so it fits this app:
// - Plain class names styled in theme.css, since the app doesn't use Tailwind.
// - `controls` picks the bar: "full" (as supplied), "playback" (play, scrub, stage) or "none".
// - "auto" resolution sizes the canvas to its box on screen times the pixel ratio (max 2),
//   instead of 2560x1440 times the pixel ratio. 4K and 8K are unchanged.
// - onBeatChange is read through a ref, so a new callback from the parent doesn't restart
//   the loop on every render.
// - Progress only drives React state when a scrub bar is shown.

export type ThreeStageBeatId =
  | "stage1Approve"
  | "stage2VendorLoad"
  | "stage3TransitAndForklift";

export interface ThreeStageBeat {
  id: ThreeStageBeatId;
  label: string;
  position: number;
}

export type CanvasResolutionPreset = "auto" | "4k" | "8k";
export type ExportFps = 24 | 30 | 60;

export interface McaThreeStageLoopProps {
  /** Total loop duration in seconds (default: 24 for a calm, unhurried pace) */
  durationSeconds?: number;
  /** Target backing-store resolution preset (default: "8k") */
  resolution?: CanvasResolutionPreset;
  autoPlay?: boolean;
  className?: string;
  /** Which control bar to show (default: "full") */
  controls?: "full" | "playback" | "none";
  onBeatChange?: (beat: ThreeStageBeat) => void;
}

const BEATS: ThreeStageBeat[] = [
  { id: "stage1Approve", label: "Stage 1 · PM → Procurement Approval", position: 0 },
  { id: "stage2VendorLoad", label: "Stage 2 · Vendor Handoff & Flatbed Load", position: 0.34 },
  { id: "stage3TransitAndForklift", label: "Stage 3 · Short Drive & PM Forklift Unload", position: 0.66 },
];

const RESOLUTION_TARGETS: Record<
  Exclude<CanvasResolutionPreset, "auto">,
  { width: number; height: number }
> = {
  "4k": { width: 3840, height: 2160 },
  "8k": { width: 7680, height: 4320 },
};

const LOGICAL_W = 2560;
const LOGICAL_H = 1440;

function pickWebmMimeType(): string | undefined {
  if (typeof MediaRecorder === "undefined") return undefined;
  const candidates = [
    "video/webm;codecs=vp9",
    "video/webm;codecs=vp8",
    "video/webm",
  ];
  return candidates.find((type) => MediaRecorder.isTypeSupported(type));
}

export const McaThreeStageLoop: React.FC<McaThreeStageLoopProps> = ({
  durationSeconds = 24,
  resolution = "8k",
  autoPlay = true,
  className = "",
  controls = "full",
  onBeatChange,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const tlRef = useRef<gsap.core.Timeline | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const exportTimerRef = useRef<number | null>(null);
  const lastBeatRef = useRef<ThreeStageBeatId | null>(null);
  const onBeatRef = useRef(onBeatChange);
  useEffect(() => { onBeatRef.current = onBeatChange; }, [onBeatChange]);
  const showScrub = controls !== "none";

  const [playing, setPlaying] = useState(autoPlay);
  const [progress, setProgress] = useState(0);
  const [activeBeat, setActiveBeat] = useState<ThreeStageBeat>(BEATS[0]);
  const [activeResolution, setActiveResolution] = useState<CanvasResolutionPreset>(resolution);
  const [exportFps, setExportFps] = useState<ExportFps>(30);
  const [isExporting, setIsExporting] = useState(false);
  const [exportStatus, setExportStatus] = useState<string | null>(null);
  const [backingSize, setBackingSize] = useState<{
    width: number;
    height: number;
    clamped: boolean;
  }>({
    width: 7680,
    height: 4320,
    clamped: false,
  });

  const [prevResolution, setPrevResolution] = useState(resolution);
  if (prevResolution !== resolution) {
    setPrevResolution(resolution);
    setActiveResolution(resolution);
  }

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const prefersReduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const applyBackingResolution = () => {
      let desiredW: number;
      let desiredH: number;
      if (activeResolution === "auto") {
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const boxW = canvas.clientWidth || LOGICAL_W / 2;
        desiredW = Math.round(boxW * dpr);
        desiredH = Math.round((boxW * dpr * LOGICAL_H) / LOGICAL_W);
      } else {
        const target = RESOLUTION_TARGETS[activeResolution];
        desiredW = target.width;
        desiredH = target.height;
      }

      canvas.width = desiredW;
      canvas.height = desiredH;

      const actualW = canvas.width;
      const actualH = canvas.height;
      const clamped = actualW !== desiredW || actualH !== desiredH;

      setBackingSize({ width: actualW, height: actualH, clamped });

      const scaleX = actualW / LOGICAL_W;
      const scaleY = actualH / LOGICAL_H;
      ctx.setTransform(scaleX, 0, 0, scaleY, 0, 0);
    };

    applyBackingResolution();
    const ro = new ResizeObserver(() => {
      if (activeResolution !== "auto") return;
      applyBackingResolution();
      render();
    });
    ro.observe(canvas);
    window.addEventListener("resize", applyBackingResolution);

    const state = {
      poX: 430,
      poY: 820,
      approved: false,
      poVisible: true,
      vendorHandWave: 0,
      loadedCrates: 0,
      truckX: 1320,
      forkliftX: 2290,
      forkHeight: 0,
      unloadedCrates: 0,
      pmOnForklift: false,
    };

    const drawBackdrop = () => {
      const grad = ctx.createLinearGradient(0, 0, 0, LOGICAL_H);
      grad.addColorStop(0, "#efe6d8");
      grad.addColorStop(0.66, "#e5dac8");
      grad.addColorStop(1, "#d6c8b2");
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, LOGICAL_W, LOGICAL_H);

      ctx.fillStyle = "rgba(120, 104, 84, 0.08)";
      for (let x = 120; x < LOGICAL_W - 120; x += 480) {
        ctx.fillRect(x, 140, 420, 860);
      }

      const groundY = 1040;
      ctx.fillStyle = "#c8baa4";
      ctx.fillRect(0, groundY, LOGICAL_W, LOGICAL_H - groundY);

      ctx.fillStyle = "#4b525a";
      ctx.fillRect(920, groundY + 18, 1280, 140);
      ctx.strokeStyle = "#e6d8be";
      ctx.lineWidth = 6;
      ctx.setLineDash([48, 36]);
      ctx.beginPath();
      ctx.moveTo(980, groundY + 88);
      ctx.lineTo(2140, groundY + 88);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.fillStyle = "#b5a68e";
      ctx.fillRect(1960, groundY - 6, 540, 24);
    };

    const drawPerson = (
      x: number,
      y: number,
      jacket: string,
      helmet: string,
      label: string,
      wave = 0
    ) => {
      ctx.save();
      ctx.translate(x, y);

      ctx.fillStyle = "rgba(42, 34, 24, 0.22)";
      ctx.beginPath();
      ctx.ellipse(0, 12, 56, 14, 0, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = "#2f353d";
      ctx.lineWidth = 20;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(-18, -76);
      ctx.lineTo(-24, 0);
      ctx.moveTo(18, -76);
      ctx.lineTo(24, 0);
      ctx.stroke();

      ctx.fillStyle = jacket;
      ctx.beginPath();
      ctx.roundRect(-42, -182, 84, 112, 22);
      ctx.fill();

      ctx.fillStyle = "#eab308";
      ctx.fillRect(-38, -134, 76, 14);

      ctx.strokeStyle = jacket;
      ctx.lineWidth = 18;
      ctx.beginPath();
      ctx.moveTo(32, -158);
      ctx.lineTo(80, -130 - wave * 48);
      ctx.stroke();

      ctx.fillStyle = "#e7b892";
      ctx.beginPath();
      ctx.arc(0, -222, 36, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = helmet;
      ctx.beginPath();
      ctx.arc(0, -234, 40, Math.PI, 0);
      ctx.lineTo(50, -230);
      ctx.lineTo(-50, -230);
      ctx.closePath();
      ctx.fill();
      ctx.restore();

      ctx.fillStyle = "rgba(38, 33, 27, 0.88)";
      ctx.beginPath();
      ctx.roundRect(x - 118, y + 32, 236, 42, 21);
      ctx.fill();
      ctx.fillStyle = "#f7f2e8";
      ctx.font = "600 18px ui-sans-serif, system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(label, x, y + 59);
    };

    const drawCrate = (x: number, y: number, w = 96, h = 76) => {
      ctx.fillStyle = "#9a5b28";
      ctx.strokeStyle = "#d99b52";
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.roundRect(x, y - h, w, h, 8);
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(x, y - h);
      ctx.lineTo(x + w, y);
      ctx.moveTo(x + w, y - h);
      ctx.lineTo(x, y);
      ctx.stroke();
    };

    const drawPO = (x: number, y: number, approved: boolean) => {
      ctx.save();
      ctx.translate(x, y);
      ctx.fillStyle = "#fffdf9";
      ctx.strokeStyle = approved ? "#15803d" : "#2563eb";
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.roundRect(-36, -48, 72, 96, 8);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = "#475569";
      ctx.fillRect(-20, -26, 40, 7);
      ctx.fillRect(-20, -8, 32, 7);
      ctx.fillRect(-20, 10, 36, 7);

      if (approved) {
        ctx.fillStyle = "#16a34a";
        ctx.beginPath();
        ctx.arc(20, 26, 16, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    };

    const drawFlatbed = (x: number, y: number, crates: number) => {
      ctx.save();
      ctx.translate(x, y);

      ctx.fillStyle = "#334155";
      ctx.beginPath();
      ctx.roundRect(-230, -34, 330, 26, 6);
      ctx.fill();

      ctx.fillStyle = "#0f4c81";
      ctx.beginPath();
      ctx.roundRect(100, -138, 134, 130, [18, 34, 6, 6]);
      ctx.fill();

      ctx.fillStyle = "#cbd5e1";
      ctx.beginPath();
      ctx.roundRect(162, -118, 56, 52, 8);
      ctx.fill();

      for (let i = 0; i < crates; i++) {
        drawCrate(-212 + i * 102, -34, 92, 72);
      }

      for (const wx of [-152, 24, 176]) {
        ctx.fillStyle = "#1e293b";
        ctx.beginPath();
        ctx.arc(wx, 8, 36, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#94a3b8";
        ctx.beginPath();
        ctx.arc(wx, 8, 14, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    };

    const drawForklift = (x: number, y: number, lift: number, holdingCrate: boolean) => {
      ctx.save();
      ctx.translate(x, y);

      ctx.fillStyle = "#334155";
      ctx.fillRect(-108, -170, 16, 170);
      const forkY = -36 - lift;
      ctx.fillStyle = "#64748b";
      ctx.fillRect(-158, forkY, 54, 12);

      if (holdingCrate) {
        drawCrate(-158, forkY, 88, 68);
      }

      ctx.fillStyle = "#d97706";
      ctx.beginPath();
      ctx.roundRect(-92, -112, 134, 102, [10, 22, 6, 6]);
      ctx.fill();

      ctx.strokeStyle = "#1e293b";
      ctx.lineWidth = 10;
      ctx.strokeRect(-66, -184, 86, 72);

      for (const wx of [-62, 18]) {
        ctx.fillStyle = "#0f172a";
        ctx.beginPath();
        ctx.arc(wx, 6, 30, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    };

    const render = () => {
      drawBackdrop();

      drawPerson(290, 1030, "#2f4858", "#eab308", "Project Manager", state.pmOnForklift ? 0 : 0.25);
      drawPerson(620, 1030, "#1f6f78", "#38bdf8", "Procurement Mgr", state.approved ? 0.4 : 0);
      drawPerson(930, 1030, "#5c4d7d", "#f97316", "Vendor Rep", state.vendorHandWave);

      for (let i = 0; i < state.unloadedCrates; i++) {
        drawCrate(2360, 1034 - i * 74, 96, 70);
      }

      drawFlatbed(state.truckX, 1032, state.loadedCrates);
      drawForklift(
        state.forkliftX,
        1032,
        state.forkHeight,
        state.forkHeight > 8 && state.unloadedCrates < 2
      );

      if (state.poVisible) {
        drawPO(state.poX, state.poY, state.approved);
      }
    };

    const notifyBeat = (beat: ThreeStageBeat) => {
      if (lastBeatRef.current !== beat.id) {
        lastBeatRef.current = beat.id;
        setActiveBeat(beat);
        onBeatRef.current?.(beat);
      }
    };

    const tl = gsap.timeline({
      repeat: -1,
      paused: prefersReduced || !autoPlay,
      defaults: { ease: "power2.inOut" },
      onUpdate() {
        if (showScrub) setProgress(tl.progress());
        render();
      },
    });

    tl.addLabel("stage1Approve", 0)
      .call(() => {
        state.approved = false;
        state.poVisible = true;
        state.loadedCrates = 0;
        state.unloadedCrates = 0;
        state.pmOnForklift = false;
        notifyBeat(BEATS[0]);
      })
      .to(state, { poX: 600, duration: durationSeconds * 0.16 }, "stage1Approve")
      .to(state, { approved: true, duration: durationSeconds * 0.16 })
      .addLabel("stage2VendorLoad")
      .call(() => notifyBeat(BEATS[1]))
      .to(state, { poX: 920, vendorHandWave: 1, duration: durationSeconds * 0.12 })
      .to(state, { loadedCrates: 3, vendorHandWave: 0.2, duration: durationSeconds * 0.2 })
      .addLabel("stage3TransitAndForklift")
      .call(() => {
        state.poVisible = false;
        state.pmOnForklift = true;
        notifyBeat(BEATS[2]);
      })
      .to(state, { truckX: 1960, duration: durationSeconds * 0.14 })
      .to(state, { forkliftX: 2140, forkHeight: 68, loadedCrates: 1, duration: durationSeconds * 0.1 })
      .to(state, { forkHeight: 0, unloadedCrates: 2, loadedCrates: 0, duration: durationSeconds * 0.1 })
      .to(state, { truckX: 1320, forkliftX: 2290, duration: durationSeconds * 0.06 });

    tlRef.current = tl;
    if (prefersReduced) {
      tl.progress(0.75).pause();
      setPlaying(false);
    }
    render();

    return () => {
      ro.disconnect();
      window.removeEventListener("resize", applyBackingResolution);
      if (exportTimerRef.current !== null) {
        window.clearTimeout(exportTimerRef.current);
      }
      if (recorderRef.current && recorderRef.current.state !== "inactive") {
        recorderRef.current.stop();
      }
      tl.kill();
      tlRef.current = null;
    };
  }, [activeResolution, autoPlay, durationSeconds, showScrub]);

  const togglePlay = () => {
    const tl = tlRef.current;
    if (!tl) return;
    if (tl.paused()) {
      tl.play();
      setPlaying(true);
    } else {
      tl.pause();
      setPlaying(false);
    }
  };

  const handleScrub = (e: React.ChangeEvent<HTMLInputElement>) => {
    const tl = tlRef.current;
    if (!tl) return;
    tl.pause();
    setPlaying(false);
    tl.progress(Number(e.target.value) / 1000);
  };

  const handleExportWebm = () => {
    const canvas = canvasRef.current;
    const tl = tlRef.current;
    if (!canvas || !tl) return;

    if (isExporting && recorderRef.current && recorderRef.current.state !== "inactive") {
      recorderRef.current.stop();
      return;
    }

    if (typeof canvas.captureStream !== "function" || typeof MediaRecorder === "undefined") {
      setExportStatus("WebM export unsupported in this browser");
      return;
    }

    const mimeType = pickWebmMimeType();
    const stream = canvas.captureStream(exportFps);
    const chunks: BlobPart[] = [];

    const bitrate =
      activeResolution === "8k"
        ? exportFps >= 60
          ? 70_000_000
          : 48_000_000
        : activeResolution === "4k"
          ? 24_000_000
          : 12_000_000;

    let recorder: MediaRecorder;
    try {
      recorder = mimeType
        ? new MediaRecorder(stream, { mimeType, videoBitsPerSecond: bitrate })
        : new MediaRecorder(stream, { videoBitsPerSecond: bitrate });
    } catch {
      setExportStatus("MediaRecorder failed to initialize");
      return;
    }

    recorderRef.current = recorder;
    setIsExporting(true);
    setExportStatus(`Recording 1 loop @ ${exportFps} FPS…`);

    recorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) {
        chunks.push(event.data);
      }
    };

    recorder.onstop = () => {
      if (exportTimerRef.current !== null) {
        window.clearTimeout(exportTimerRef.current);
        exportTimerRef.current = null;
      }
      stream.getTracks().forEach((track) => track.stop());

      const blob = new Blob(chunks, { type: mimeType || "video/webm" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `mca-procurement-loop-${backingSize.width}x${backingSize.height}-${exportFps}fps.webm`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);

      recorderRef.current = null;
      setIsExporting(false);
      setExportStatus(`Saved ${exportFps} FPS WebM`);
    };

    tl.progress(0).play();
    setPlaying(true);
    recorder.start(250);

    exportTimerRef.current = window.setTimeout(() => {
      if (recorder.state !== "inactive") {
        recorder.stop();
      }
    }, Math.ceil(durationSeconds * 1000));
  };

  return (
    <div className={`mca-loop ${className}`}>
      <canvas
        ref={canvasRef}
        className="mca-loop-canvas"
        role="img"
        aria-label="A purchase order is approved, the vendor loads a flatbed truck, and the project manager unloads the delivery with a forklift."
      />
      {controls !== "none" && (
        <div className="mca-loop-bar">
          <button type="button" onClick={togglePlay} disabled={isExporting} className="mca-loop-btn">
            {playing ? "Pause" : "Play"}
          </button>
          <input
            type="range"
            min={0}
            max={1000}
            value={Math.round(progress * 1000)}
            onChange={handleScrub}
            disabled={isExporting}
            aria-label="Loop progress"
            className="mca-loop-range"
          />
          {controls === "full" && (
            <>
              <select
                value={activeResolution}
                onChange={(e) => setActiveResolution(e.target.value as CanvasResolutionPreset)}
                disabled={isExporting}
                aria-label="Canvas backing resolution"
                className="mca-loop-select"
              >
                <option value="8k">8K (7680×4320)</option>
                <option value="4k">4K (3840×2160)</option>
                <option value="auto">Auto DPR</option>
              </select>
              <select
                value={exportFps}
                onChange={(e) => setExportFps(Number(e.target.value) as ExportFps)}
                disabled={isExporting}
                aria-label="Export FPS"
                className="mca-loop-select"
              >
                <option value={24}>24 FPS</option>
                <option value={30}>30 FPS</option>
                <option value={60}>60 FPS</option>
              </select>
              <button type="button" onClick={handleExportWebm} className="mca-loop-btn amber">
                {isExporting ? "Stop & Save WebM" : "Export WebM"}
              </button>
            </>
          )}
          <span className="mca-loop-status">
            {exportStatus ??
              (controls === "full"
                ? `${activeBeat.label} · ${backingSize.width}×${backingSize.height}${backingSize.clamped ? " (clamped)" : ""}`
                : activeBeat.label)}
          </span>
        </div>
      )}
    </div>
  );
};

export default McaThreeStageLoop;
