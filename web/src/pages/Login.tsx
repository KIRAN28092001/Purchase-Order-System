import { useState, type FormEvent } from "react";
import { useAuth } from "../lib/auth";
import { errText, supabase } from "../lib/supabase";

function AuthCard({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="center">
      <div className="card auth">
        <div className="card-b">
          <div className="brand" style={{ padding: 0, marginBottom: 18, color: "var(--text)" }}>
            <div className="logo">MCA</div>
            <div><b style={{ color: "var(--text)" }}>MCA Procurement</b><span style={{ color: "var(--text-2)" }}>MC Aquatic Construction</span></div>
          </div>
          <h1 style={{ fontSize: 18, margin: "0 0 14px" }}>{title}</h1>
          {children}
        </div>
      </div>
    </div>
  );
}

export function Login() {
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
        const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
        if (error) throw error;
      } else {
        const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), { redirectTo: window.location.origin + import.meta.env.BASE_URL });
        if (error) throw error;
        setOk("If that email has an account, a reset link is on its way.");
      }
    } catch (e) {
      const m = errText(e);
      setErr(/invalid login/i.test(m) ? "Email or password is wrong." : m);
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthCard title={mode === "in" ? "Sign in" : "Reset password"}>
      <form onSubmit={submit} className="stack">
        <div className="f"><label htmlFor="em">Email</label>
          <input id="em" className="inp" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></div>
        {mode !== "reset" && (
          <div className="f"><label htmlFor="pw">Password</label>
            <input id="pw" className="inp" type="password" autoComplete="current-password" required
              value={password} onChange={(e) => setPassword(e.target.value)} /></div>)}
        {err && <div className="err" role="alert">{err}</div>}
        {ok && <div className="ok">{ok}</div>}
        <button className="btn pri" style={{ width: "100%", justifyContent: "center" }} disabled={busy}>
          {busy ? "Please wait" : mode === "in" ? "Sign in" : "Send reset link"}
        </button>
      </form>
      <div style={{ display: "flex", justifyContent: "space-between", marginTop: 14, fontSize: 12.5 }}>
        {mode !== "in" ? <a href="#" onClick={(e) => { e.preventDefault(); setMode("in"); setErr(""); setOk(""); }}>Back to sign in</a>
          : <a href="#" onClick={(e) => { e.preventDefault(); setMode("reset"); setErr(""); }}>Forgot password?</a>}
        {mode === "in" && <span className="faint">Need an account? Ask an administrator.</span>}
      </div>
    </AuthCard>
  );
}

export function Pending() {
  const { access, signOut, refresh } = useAuth();
  return (
    <AuthCard title="Waiting for access">
      <p className="muted" style={{ marginTop: 0 }}>
        You're signed in as <b>{access?.email}</b>. An administrator needs to activate your account and give you a role before you can use the system.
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
  const { doneRecovering } = useAuth();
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
    <AuthCard title="Set a new password">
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
