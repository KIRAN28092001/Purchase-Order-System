// Cinematic workspace transitions.
//
// Every navigation in the app goes through this history object, so links, the back button,
// redirects and nav() calls all get the same treatment without touching each page. It uses
// the browser's View Transitions API: the old screen is captured, React renders the new one,
// and CSS animates between the two (see "workspace transitions" in theme.css).
//
// What it decides here:
//  - the direction: deeper (into a project, PO or vendor), back out, sideways between
//    sections, or a tab change on the same screen;
//  - the shared element: the row the user clicked grows into the new page header;
//  - when to reveal: it waits briefly for the new screen's data so the header lands with
//    its real title instead of a spinner.
// Nothing here changes where a navigation goes. With reduced motion, or in a browser without
// view transitions, navigation happens exactly as before with no animation.
import { flushSync } from "react-dom";
import { UNSAFE_createBrowserHistory, type Location } from "react-router-dom";

type Update = { action: unknown; location: Location; delta: number | null };
type Listener = (u: Update) => void;

const base = UNSAFE_createBrowserHistory({ v5Compat: true });
const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

// Order of the sections in the side bar, for sideways movement.
const SECTIONS = ["", "projects", "purchase-orders", "receiving", "invoices", "payments", "reconciliation",
  "reports", "vendors", "approvals", "notifications", "settings"];
const DETAIL = /^\/(projects|purchase-orders|vendors)\/[^/]+$/;

export const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const supported = () => typeof document.startViewTransition === "function" && !reducedMotion();

const appPath = (l: Location) => (l.pathname.startsWith(BASE) ? l.pathname.slice(BASE.length) : l.pathname) || "/";
const parts = (p: string) => p.split("/").filter(Boolean);

type Kind = "deeper" | "back" | "left" | "right" | "tab" | null;
function kindOf(from: Location, to: Location): Kind {
  const a = appPath(from), b = appPath(to);
  if (a === b) {
    if (from.search === to.search) return null; // hash or state only
    // Filters typed into a box update the URL as you type: no transition for those.
    const el = document.activeElement;
    if (el && (el.tagName === "INPUT" || el.tagName === "SELECT" || el.tagName === "TEXTAREA")) return null;
    return "tab";
  }
  const pa = parts(a), pb = parts(b);
  if (pa[0] === pb[0]) return pb.length > pa.length ? "deeper" : pb.length < pa.length ? "back" : "right";
  if (pb.length > 1 && pb.length > pa.length) return "deeper";
  if (pa.length > 1 && pb.length < pa.length && SECTIONS.indexOf(pb[0] ?? "") < 0) return "back";
  const ia = SECTIONS.indexOf(pa[0] ?? ""), ib = SECTIONS.indexOf(pb[0] ?? "");
  return ib >= ia ? "right" : "left";
}

// The last thing the user pressed, to find the row that should grow into the next header.
let lastPress: { el: Element; at: number } | null = null;
if (typeof window !== "undefined") {
  window.addEventListener("pointerdown", (e) => { if (e.target instanceof Element) lastPress = { el: e.target, at: Date.now() }; }, true);
  window.addEventListener("keydown", (e) => {
    if ((e.key === "Enter" || e.key === " ") && document.activeElement) lastPress = { el: document.activeElement, at: Date.now() };
  }, true);
}
function heroSource(to: Location): HTMLElement | null {
  if (!DETAIL.test(appPath(to)) || !lastPress || Date.now() - lastPress.at > 1500) return null;
  const el = lastPress.el.closest("tr, .list li, .nlist li, .pick, .hero-src");
  return el instanceof HTMLElement && el.isConnected && !el.closest(".modal, .drawer, .notif, .menu") ? el : null;
}

// Wait until the new screen has its data, or give up after a short cap and show it loading.
function settled(cap: number) {
  return new Promise<void>((resolve) => {
    const t0 = performance.now();
    const check = () => {
      const main = document.querySelector("#root .main");
      if (!main || !main.querySelector(".loading") || performance.now() - t0 > cap) resolve();
      else window.setTimeout(check, 20);
    };
    check();
  });
}

const root = document.documentElement;
let running: ViewTransition | null = null;

function run(kind: Exclude<Kind, null>, apply: () => void, hero: HTMLElement | null) {
  running?.skipTransition();
  root.dataset.vt = kind;
  if (hero) hero.style.viewTransitionName = "hero";
  const vt = document.startViewTransition(async () => {
    if (hero) { hero.style.viewTransitionName = ""; root.dataset.hero = "1"; }
    flushSync(apply);
    window.scrollTo(0, 0);
    await settled(kind === "tab" ? 160 : 420);
  });
  running = vt;
  // A transition the browser cuts short (a resize, a newer navigation) rejects these
  // promises. The navigation itself has already happened, so there's nothing to report.
  vt.ready.catch(() => {});
  vt.finished.catch(() => {}).then(() => {
    if (running !== vt) return;
    running = null;
    delete root.dataset.vt;
    delete root.dataset.hero;
  });
}

let current = base.location;
function listen(fn: Listener) {
  return base.listen((u: Update) => {
    const from = current;
    current = u.location;
    const kind = supported() ? kindOf(from, u.location) : null;
    // Always hand the router the latest location, even if a quicker click replaced this one.
    const apply = () => fn({ ...u, location: base.location });
    if (!kind) { apply(); return; }
    run(kind, apply, kind === "deeper" ? heroSource(u.location) : null);
  });
}

export const history = new Proxy(base, {
  get(target, prop, receiver) { return prop === "listen" ? listen : Reflect.get(target, prop, receiver); },
});

// Signing in. The sign-in screen stays up ("held") from the moment the password is sent
// until the user's access has loaded, so the workspace appears complete instead of flashing
// the waiting screen. Then the stage falls away and the workspace comes forward.
let held = false;
const holders = new Set<() => void>();
export const holdLogin = (v: boolean) => { held = v; holders.forEach((f) => f()); };
export const loginHeld = {
  get: () => held,
  subscribe: (f: () => void) => { holders.add(f); return () => { holders.delete(f); }; },
};
export function enterWorkspace() {
  if (!supported()) { holdLogin(false); return; }
  running?.skipTransition();
  root.dataset.vt = "enter";
  const vt = document.startViewTransition(async () => {
    flushSync(() => holdLogin(false));
    await settled(500);
  });
  vt.ready.catch(() => {});
  vt.finished.catch(() => {}).then(() => delete root.dataset.vt);
}
