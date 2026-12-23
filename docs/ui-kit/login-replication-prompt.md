# Prompt: rebuild my login page with the MCA Procurement look

Copy everything below the line into Claude (or Claude Code) in the other project. It goes with `ui-replication-prompt.md`, which sets up the app theme this page builds on. Apply that one first.

---

I want this app's login page to look and move exactly like the login page of my other app, MCA Procurement. Use the design below exactly as written: the same colors, fonts, sizes, spacing, radii, shadows, motion timings and easing. Below the instructions are the real stylesheet and components from that app. Treat them as the source of truth.

Keep my app's own sign-in logic: the auth provider, the calls, the error handling, password reset and any redirects. Only the look, the layout and the motion change. Change the brand name, the logo letters, the headline and the short line under the film to my app's own.

## What it looks like

- **One room, two parts.** The whole screen (`.stage`) is a matte beige room: a warm light at 36% across and 42% down, a soft darker falloff at the edges, a `#eee6d8` to `#e2d6c3` gradient, and a fine film-grain texture over it. No lines, no gloss.
- **Left: the story** (`.stage-copy`, up to 1120 px wide). From the top:
  - a mono eyebrow, 11 px, uppercase, tracked 0.14em, in `#87390a`;
  - a big Fraunces headline, `clamp(30px, 3.3vw, 50px)`, weight 440, tracking -0.032em, line height 0.98, with softer letterforms (`"SOFT" 60, "WONK" 1`) and one word in italic (weight 380, `#87390a`);
  - the film, a 16:9 matte screen with a 14 px radius, a soft inner vignette, a deep soft shadow, and slightly reduced saturation;
  - one short sentence, 14 px, `#4f4740`, up to 560 px wide.
- **Right: the sign-in card** (`.panel`, 320 to 380 px wide). It's `#faf6ef` paper with a 20 px radius, a hairline inner border and a deep soft shadow. From the top:
  - the brand row (the app's logo tile and name);
  - a Fraunces title, 30 px, weight 500;
  - a 13 px lead line;
  - 12 px labels;
  - 44 px inputs with a 12 px radius on `#f3ece1`, turning `#fffdf9` on focus;
  - a 46 px full-width primary button with a 12 px radius;
  - a footer row with "Forgot password?" on the left and a quiet note on the right.
- **While signing in,** the button shows a small white spinner and "Please wait", and both fields stay as typed.
- **Errors** use the app's `.err` box, in plain words, for example "Email or password is wrong."
- **Phones (900 px and below):** one column. The card comes first, then the headline (28 px) and the film. The closing sentence is hidden.

## How it moves

- On load, the card rises 18 px from scale 0.985 and comes into focus from a 4 px blur over 900 ms. The story column rises 22 px over 1100 ms, starting 150 ms later. Both use `--e-out` `cubic-bezier(.16,1,.3,1)`.
- The film plays muted on a loop with no controls and no sound. It's hidden from screen readers. With reduced motion it doesn't start, and the poster frame shows instead.
- **Signing in to the app** is one cinematic move (980 ms, `--d-cinema`):
  - The login screen stays up from the moment the password is sent until the user's access has loaded, so the app never flashes a half-loaded or waiting screen.
  - Then the stage flies through: it scales to 1.14, blurs 6 px and fades, on `--e-in`.
  - The app comes forward from scale 0.94, 24 px low, starting partway in.
  - The side bar slides in from the left (40 px) at 30% of the way, and the top bar drops in (24 px) at 35%.
  - This uses the View Transitions API, through `enterWorkspace()` in Appendix C. If the sign-in is refused, nothing moves and the error shows.
  - If access hasn't loaded after 4 seconds, let the app show whatever it would normally show.
- With `prefers-reduced-motion: reduce` or a browser without view transitions, there's no animation at all, and sign-in works exactly the same.

## How to apply it

1. Make sure the app theme from `ui-replication-prompt.md` is in place: fonts, tokens, `.btn`, `.inp`, `.f`, `.err`, `.logo` and `.brand`.
2. Add `login.css` (Appendix A) after the app's stylesheets.
3. Build the login screen with the structure in Appendix B: `AuthCard` (the stage, story column and card) and `Login` (the form). Keep my app's sign-in calls in place of the Supabase ones. Use `AuthCard` for every screen shown before the app itself: sign in, reset password, choose a new password, waiting for access.
4. Add the film component (Appendix D). The MCA film is in the MCA repository at `web/public/login/`: a 5-second loop as WebM (700 KB), MP4 (1 MB) and a JPEG poster (26 KB). Use those files, or my own 16:9 loop under the same names. Keep it silent, under about 1 MB, and give it a poster frame.
5. Add the sign-in hold and `enterWorkspace()` (Appendix C) next to the app's screen transition code. The app's gate must keep showing the login screen while `loginHeld` is true:
   ```tsx
   const held = useSyncExternalStore(loginHeld.subscribe, loginHeld.get);
   if (!session || held) return <Login />;
   ```
6. Check it at 1440 px and 390 px wide, with a wrong password, with the right one, and with reduced motion on.

## Writing

Sentence case. Short, plain sentences. No em dashes. Keep the headline to one line of about six words with one word in italic.

---

## Appendix A: login.css

```css
/* Login page. Load after the app theme (styles.css + theme.css), which supplies the tokens,
   fonts, .btn, .inp, .f, .err, .ok, .stack, .logo and .brand these rules build on. */

/* ---------- login stage: a matte beige room with the film as the screen ---------- */
.stage{position:relative;isolation:isolate;min-height:100vh;min-height:100dvh;color:var(--text);overflow:hidden;
  background:
    radial-gradient(900px 620px at 36% 42%,rgba(255,250,240,.8),transparent 70%),
    radial-gradient(1500px 950px at 50% 50%,transparent 50%,rgba(150,120,80,.22) 100%),
    linear-gradient(180deg,#eee6d8,#e2d6c3);
  display:grid;grid-template-columns:minmax(0,1fr) minmax(320px,380px);align-items:center;gap:clamp(24px,3vw,48px);padding:32px clamp(16px,3vw,48px)}
.stage::before{content:"";position:absolute;inset:0;z-index:-1;pointer-events:none;background:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='180' height='180'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='.85' numOctaves='3' stitchTiles='stitch'/%3E%3CfeColorMatrix values='0 0 0 0 .5 0 0 0 0 .45 0 0 0 0 .4 0 0 0 .55 0'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E") 0 0/180px 180px;opacity:.4;mix-blend-mode:multiply}
.stage-copy{position:relative;z-index:2;width:100%;max-width:1120px;justify-self:center;animation:copy-in 1100ms var(--e-out) 150ms backwards}
.stage-copy .eyebrow{font-family:var(--mono);font-size:11px;letter-spacing:.18em;text-transform:uppercase;color:#87390a}
.stage-copy .stage-title{font-size:clamp(24px,2.5vw,38px);font-weight:600;letter-spacing:-.035em;line-height:1.06;margin:10px 0 18px;color:#1c1917;text-wrap:balance}
.stage-copy>p:last-child{color:#4f4740;font-size:14px;max-width:560px;margin:16px 0 0}
.panel{position:relative;z-index:3;border-radius:20px;padding:30px 28px 24px;background:#faf6ef;color:var(--text);
  box-shadow:inset 0 0 0 1px rgba(120,100,70,.16),0 40px 70px -36px rgba(90,70,40,.45),0 8px 20px -12px rgba(90,70,40,.22);animation:panel-in 900ms var(--e-out) backwards}
.panel .brand{height:auto;border:0;padding:0;margin-bottom:26px;justify-content:flex-start}
.panel .brand>div:not(.logo){display:block}
.panel .brand b{color:var(--text)}
.panel .brand span{color:var(--text-3)}
.panel h1{font-size:22px;font-weight:600;letter-spacing:-.025em;margin:0 0 4px;color:var(--text)}
.panel .lead{color:var(--text-2);margin:0 0 22px;font-size:13px}
.panel .f label{color:var(--text-2);font-weight:500;font-size:12px}
.panel .inp{height:44px;border-radius:12px;font-size:14px;padding:0 14px;background:#f3ece1;border-color:rgba(120,100,70,.2)}
.panel .inp:hover{border-color:rgba(120,100,70,.34)}
.panel .inp:focus{background:#fffdf9}
.panel .btn.pri{height:46px;border-radius:12px;font-size:14px;font-weight:600;letter-spacing:-.01em}
.panel .busy{display:inline-block;width:14px;height:14px;border:2px solid rgba(255,255,255,.35);border-top-color:#fff;border-radius:50%;animation:sp .7s linear infinite}
.panel-foot{display:flex;justify-content:space-between;gap:12px;margin-top:18px;font-size:12.5px}
@keyframes panel-in{from{opacity:0;transform:translateY(18px) scale(.985);filter:blur(4px)}}
@keyframes copy-in{from{opacity:0;transform:translateY(22px)}}

/* the sign-in film: a matte screen with a soft vignette */
.mca-loop{position:relative;overflow:hidden;border-radius:14px;background:#d9ccb8;
  box-shadow:0 0 0 1px rgba(120,100,70,.14),0 50px 90px -44px rgba(90,70,40,.55),0 14px 30px -18px rgba(90,70,40,.3)}
.mca-loop::after{content:"";position:absolute;inset:0;pointer-events:none;box-shadow:inset 0 0 110px 6px rgba(60,45,25,.22)}
.mca-loop-canvas{display:block;width:100%;aspect-ratio:16/9;object-fit:cover;background:#e5dac8;filter:saturate(.9) contrast(1.02)}

/* type */
.panel h1,.stage-copy .stage-title{font-family:var(--serif);font-optical-sizing:auto;font-variation-settings:"SOFT" 40,"WONK" 0}
.stage-copy .stage-title{font-size:clamp(30px,3.3vw,50px);font-weight:440;letter-spacing:-.032em;line-height:.98;margin:12px 0 22px;font-variation-settings:"SOFT" 60,"WONK" 1}
.stage-copy .stage-title em{font-style:italic;font-weight:380;letter-spacing:-.02em;color:#87390a}
.panel h1{font-size:30px;font-weight:500;letter-spacing:-.024em;line-height:1.05;margin:0 0 8px}
.panel .brand b{font-weight:680;letter-spacing:-.012em}
.stage-copy .eyebrow{font-family:var(--mono);font-weight:500;letter-spacing:.14em}
.panel-foot a{white-space:nowrap}

/* phones: the form comes first, the film below it */
@media (max-width:900px){
  .stage{grid-template-columns:minmax(0,1fr);align-content:start;padding:24px 16px 32px;gap:22px}
  .panel{order:-1;padding:24px 22px 22px}
  .stage-copy .stage-title{font-size:22px;margin:8px 0 14px}
  .stage-copy>p:last-child{display:none}
}
@media (max-width:900px){.stage-copy .stage-title{font-size:28px;margin:8px 0 14px}}

/* signing in: the stage falls away and the workspace comes forward */
:root[data-vt=enter]::view-transition-old(root),:root[data-vt=enter]::view-transition-old(page-lead){animation:var(--d-cinema) var(--e-in) both fly-through}
:root[data-vt=enter]::view-transition-new(root),:root[data-vt=enter]::view-transition-new(page-lead){animation:var(--d-cinema) var(--e-out) calc(var(--d-cinema) * .25) both arrive}
:root[data-vt=enter]::view-transition-new(frame-side){animation:var(--d-cinema) var(--e-out) calc(var(--d-cinema) * .3) both side-in}
:root[data-vt=enter]::view-transition-new(frame-top){animation:var(--d-cinema) var(--e-out) calc(var(--d-cinema) * .35) both top-in}
@keyframes fly-through{to{opacity:0;transform:scale(1.14);filter:blur(6px)}}
@keyframes arrive{from{opacity:0;transform:scale(.94) translateY(24px)}}
@keyframes side-in{from{opacity:0;transform:translateX(-40px)}}
@keyframes top-in{from{opacity:0;transform:translateY(-24px)}}
@keyframes sp{to{transform:rotate(360deg)}}
```

## Appendix B: Login.tsx (the stage, the card and the sign-in form)

The Supabase calls and `useAuth` are MCA's. Use my app's own. `errText` turns an error into a readable message. The other screens in this file (`Pending`, `SetPassword` and so on) wrap their content in the same `AuthCard`.

```tsx
import { useEffect, useState, type FormEvent } from "react";
import { LoginFilm } from "../components/LoginFilm";
import { useAuth } from "../lib/auth";
import { enterWorkspace, holdLogin } from "../lib/motion";
import { errText, rpc, supabase } from "../lib/supabase";

// Every screen before the workspace shares the stage: the three-stage procurement film and a
// short statement on the left, the panel on the right.
export function AuthCard({ title, lead, children }: { title: string; lead?: string; children: React.ReactNode }) {
  return (
    <div className="stage">
      <aside className="stage-copy" aria-label="About MCA Procurement">
        <div className="eyebrow">MC Aquatic Construction</div>
        <p className="stage-title">From approved PO to <em>materials</em> on site.</p>
        <LoginFilm />
        <p>Procurement and cost control for every MCA job, from the first PO to the last payment.</p>
      </aside>
      <main className="panel">
        <div className="brand">
          <div className="logo">MCA</div>
          <div><b>MCA Procurement</b><span>MC Aquatic Construction</span></div>
        </div>
        <h1>{title}</h1>
        {lead && <p className="lead">{lead}</p>}
        {children}
      </main>
    </div>
  );
}

export function Login() {
  const { session, access } = useAuth();
  const [entering, setEntering] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [mode, setMode] = useState<"in" | "reset">("in");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [ok, setOk] = useState("");

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setErr(""); setOk("");
    try {
      if (mode === "in") {
        holdLogin(true);
        const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
        if (error) { holdLogin(false); throw error; }
        setEntering(true);
      } else {
        const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), { redirectTo: window.location.origin + import.meta.env.BASE_URL });
        if (error) throw error;
        setOk("If that email has an account, a reset link is on its way.");
      }
    } catch (e) {
      holdLogin(false);
      const m = errText(e);
      setErr(/invalid login/i.test(m) ? "Email or password is wrong." : m);
    } finally {
      setBusy(false);
    }
  };

  // The password was accepted: once the user's access has loaded, hand over to the workspace.
  useEffect(() => {
    if (!entering || !session) return;
    if (access) { enterWorkspace(); return; }
    const t = window.setTimeout(() => holdLogin(false), 4000);
    return () => window.clearTimeout(t);
  }, [entering, session, access]);

  return (
    <AuthCard title={mode === "in" ? "Sign in" : "Reset password"}
      lead={mode === "in" ? "Use the email and password your administrator set up for you." : "We'll email you a link to set a new password."}>
      <form onSubmit={submit} className="stack">
        <div className="f"><label htmlFor="em">Email</label>
          <input id="em" className="inp" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></div>
        {mode !== "reset" && (
          <div className="f"><label htmlFor="pw">Password</label>
            <input id="pw" className="inp" type="password" autoComplete="current-password" required
              value={password} onChange={(e) => setPassword(e.target.value)} /></div>)}
        {err && <div className="err" role="alert">{err}</div>}
        {ok && <div className="ok">{ok}</div>}
        <button className="btn pri" style={{ width: "100%", justifyContent: "center" }} disabled={busy || entering}>
          {busy || entering ? <><span className="busy" aria-hidden="true" />Please wait</> : mode === "in" ? "Sign in" : "Send reset link"}
        </button>
      </form>
      <div className="panel-foot">
        {mode !== "in" ? <a href="#" onClick={(e) => { e.preventDefault(); setMode("in"); setErr(""); setOk(""); }}>Back to sign in</a>
          : <a href="#" onClick={(e) => { e.preventDefault(); setMode("reset"); setErr(""); }}>Forgot password?</a>}
        {mode === "in" && <span className="faint">Need an account? Ask an administrator.</span>}
      </div>
    </AuthCard>
  );
}

export function Pending() {
  const { access, signOut, refresh } = useAuth();
  const [asked, setAsked] = useState(false);
  // Someone who came from an invitation: let the approvers know they're waiting (once).
  useEffect(() => { rpc<boolean>("request_approval").then(setAsked, () => {}); }, []);
  return (
    <AuthCard title="Waiting for approval">
      <p className="muted" style={{ marginTop: 0 }}>
        You're signed in as <b>{access?.email}</b>. {asked
          ? "Your password is set. An administrator has been told and needs to approve your account. You'll get an email when it's done."
          : "An administrator needs to activate your account and give you a role before you can use the system."}
      </p>
      <div style={{ display: "flex", gap: 8 }}>
        <button className="btn pri" onClick={refresh}>Check again</button>
        <button className="btn" onClick={signOut}>Sign out</button>
      </div>
    </AuthCard>
  );
}

export function NotConfigured() {
  return (
    <AuthCard title="Setup needed">
      <p className="muted" style={{ marginTop: 0 }}>
        This build has no database connection. Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY in web/.env.local and rebuild. See docs/setup.md.
      </p>
    </AuthCard>
  );
}

export function SetPassword() {
  const { doneRecovering, invited, session } = useAuth();
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (pw.length < 10) { setErr("Use at least 10 characters."); return; }
    if (!/[a-z]/.test(pw) || !/[A-Z]/.test(pw) || !/[0-9]/.test(pw)) { setErr("Use upper and lower case letters and at least one number."); return; }
    if (pw !== pw2) { setErr("The two passwords don't match."); return; }
    setBusy(true); setErr("");
    const { error } = await supabase.auth.updateUser({ password: pw });
    setBusy(false);
    if (error) setErr(errText(error)); else doneRecovering();
  };
  return (
    <AuthCard title={invited ? "Choose your password" : "Set a new password"}
      lead={invited ? `Welcome to MCA Procurement. You'll sign in as ${session?.user.email || "this email address"} with the password you choose here.` : undefined}>
      <form onSubmit={submit} className="stack">
        <div className="f"><label htmlFor="np">New password</label>
          <input id="np" className="inp" type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} /></div>
        <div className="f"><label htmlFor="np2">Type it again</label>
          <input id="np2" className="inp" type="password" autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} /></div>
        {err && <div className="err" role="alert">{err}</div>}
        <button className="btn pri" style={{ width: "100%", justifyContent: "center" }} disabled={busy}>{busy ? "Saving" : "Save password"}</button>
      </form>
    </AuthCard>
  );
}
```

## Appendix C: the sign-in hold and the move into the app (end of motion.ts)

`supported()`, `settled()`, `root` and `running` are defined earlier in `motion.ts`, which is Appendix C of `ui-replication-prompt.md`.

```ts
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
```

## Appendix D: LoginFilm.tsx

```tsx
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
```
