import { Figure } from "./Figure";
import { createContext, useCallback, useContext, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { label, STATUS_COLOR } from "../lib/format";

const PATHS: Record<string, ReactNode> = {
  grid: <><rect x="3" y="3" width="7" height="7" rx="1.5" /><rect x="14" y="3" width="7" height="7" rx="1.5" /><rect x="3" y="14" width="7" height="7" rx="1.5" /><rect x="14" y="14" width="7" height="7" rx="1.5" /></>,
  folder: <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />,
  pen: <><path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16z" /><path d="M13.5 6.5l4 4M14 20h6" /></>,
  file: <><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5M9 13h6M9 17h4" /></>,
  store: <><path d="M4 10v10h16V10M3 6l1.5-3h15L21 6v2a3 3 0 0 1-6 0 3 3 0 0 1-6 0 3 3 0 0 1-6 0z" /><path d="M10 20v-5h4v5" /></>,
  check: <><circle cx="12" cy="12" r="9" /><path d="m8 12 3 3 5-6" /></>,
  gear: <><circle cx="12" cy="12" r="3" /><path d="M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1" /></>,
  search: <><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></>,
  bell: <path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.9 1.9 0 0 0 3.4 0" />,
  plus: <path d="M12 5v14M5 12h14" />,
  chev: <path d="m9 6 6 6-6 6" />,
  x: <path d="M6 6l12 12M18 6 6 18" />,
  clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
  alert: <path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0zM12 9v4M12 17h.01" />,
  trash: <path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" />,
  print: <><path d="M6 9V3h12v6M6 18H4v-7h16v7h-2" /><rect x="6" y="14" width="12" height="7" /></>,
  more: <><circle cx="5" cy="12" r="1.3" /><circle cx="12" cy="12" r="1.3" /><circle cx="19" cy="12" r="1.3" /></>,
  truck: <><path d="M3 6h11v10H3zM14 9h4l3 3v4h-7" /><circle cx="7" cy="17.5" r="1.8" /><circle cx="17" cy="17.5" r="1.8" /></>,
  invoice: <><path d="M6 3h12v18l-3-2-3 2-3-2-3 2z" /><path d="M9 8h6M9 12h6M9 16h3" /></>,
  pay: <><rect x="2.5" y="6" width="19" height="12" rx="2" /><circle cx="12" cy="12" r="2.5" /><path d="M6 9.5v5M18 9.5v5" /></>,
  chart: <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />,
  scale: <><path d="M12 3v18M5 21h14M4 7h16M7 7l-3 7a3 3 0 0 0 6 0zM17 7l-3 7a3 3 0 0 0 6 0z" /></>,
  out: <path d="M15 4h4a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-4M10 17l5-5-5-5M15 12H3" />,
};

export function Icon({ n, className = "i" }: { n: keyof typeof PATHS | string; className?: string }) {
  return <svg className={className} viewBox="0 0 24 24" aria-hidden="true">{PATHS[n]}</svg>;
}

export function Badge({ s, text }: { s: string; text?: string }) {
  return <span className={`b ${STATUS_COLOR[s] || "gray"}`}>{text || label(s)}</span>;
}

export function Meter({ pct }: { pct: number }) {
  const cls = pct >= 1 ? "red" : pct >= 0.75 ? "amber" : "";
  return (
    <div className="meter">
      <div className="trk"><div className={`fill ${cls}`} style={{ width: `${Math.min(Math.max(pct, 0), 1) * 100}%` }} /></div>
      <span className="pct num">{Math.round(pct * 100)}%</span>
    </div>
  );
}

export const Loading = () => <div className="loading"><span className="spin" aria-label="Loading" /></div>;
/** A whole page still loading: keeps the header band in place (with placeholder bars) so the
 *  page doesn't flash empty and then jump when the data arrives. */
export const PageLoading = () => (<>
  <div className="ph ph-wait" aria-hidden="true"><div><span className="sk sk-h" /><span className="sk sk-p" /></div></div>
  <Loading />
</>);
export const ErrorBox = ({ msg, retry }: { msg: string; retry?: () => void }) => (
  <div className="err" role="alert">{msg}{retry && <> <button className="btn sm" style={{ marginLeft: 8 }} onClick={retry}>Try again</button></>}</div>
);
export const Empty = ({ children }: { children: ReactNode }) => <div className="empty">{children}</div>;

export function Kpi({ l, v, s, color }: { l: string; v: string; s?: string; color: string }) {
  return (
    <div className="card kpi">
      <div className="l"><span className="tag" style={{ background: color }} />{l}</div>
      <Figure v={v} className="v num" />
      {s && <div className="s">{s}</div>}
    </div>
  );
}

export function Stat({ l, v, s, bad }: { l: string; v: string; s?: string; bad?: boolean }) {
  return <div><div className="l">{l}</div><Figure v={v} className={`v num${bad ? " bad" : ""}`} />{s && <div className="s">{s}</div>}</div>;
}

export function Modal({ title, children, footer, onClose, wide }: {
  title: string; children: ReactNode; footer: ReactNode; onClose: () => void; wide?: boolean;
}) {
  return (
    <div className="modal-bg" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={`modal ${wide ? "wide" : ""}`} role="dialog" aria-modal="true" aria-label={title}>
        <h2 className="mh">{title}</h2>
        <div className="mb">{children}</div>
        <div className="mf">{footer}</div>
      </div>
    </div>
  );
}

export function Field({ label: l, children, req, hint, className = "" }: {
  label: string; children: ReactNode; req?: boolean; hint?: string; className?: string;
}) {
  // The label names the first control inside, whatever markup wraps it.
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const c = box.current?.querySelector<HTMLElement>("input:not([type=hidden]), select, textarea");
    if (c && !c.getAttribute("aria-label")) c.setAttribute("aria-labelledby", id);
  });
  return (
    <div className={`f ${className}`} ref={box}>
      <label id={id}>{l}{req && <span className="req"> *</span>}</label>
      {children}
      {hint && <div className="hint">{hint}</div>}
    </div>
  );
}

// ---------- toasts ----------
type ToastFn = (msg: string, bad?: boolean) => void;
const ToastCtx = createContext<ToastFn>(() => {});
export function ToastProvider({ children }: { children: ReactNode }) {
  const [t, setT] = useState<{ msg: string; bad: boolean } | null>(null);
  const show = useCallback<ToastFn>((msg, bad = false) => {
    setT({ msg, bad });
    window.setTimeout(() => setT((cur) => (cur?.msg === msg ? null : cur)), bad ? 6000 : 3000);
  }, []);
  return (
    <ToastCtx.Provider value={show}>
      {children}
      {t && <div className={`toast ${t.bad ? "bad" : ""}`} role="status">{t.msg}</div>}
    </ToastCtx.Provider>
  );
}
export const useToast = () => useContext(ToastCtx);
