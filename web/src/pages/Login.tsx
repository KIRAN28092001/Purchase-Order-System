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
