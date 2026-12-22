import { useEffect, useState } from "react";
import { AuthCard } from "./Login";
import { useAuth } from "../lib/auth";
import { errText, supabase } from "../lib/supabase";
import { Loading } from "../components/ui";

type Details = { authorization_id: string; redirect_uri: string; client: { name: string; uri: string }; scope?: string };

// Supabase Auth sends people here when an app such as Claude asks to connect to their
// account (OAuth 2.1). Approving lets that app act as the signed-in person, with the same
// role and permissions they have on screen.
export function ConsentPage() {
  const { access, signOut } = useAuth();
  const id = new URLSearchParams(window.location.search).get("authorization_id") || "";
  const [d, setD] = useState<Details | null>(null);
  const [err, setErr] = useState(id ? "" : "This link is missing its authorization request. Start the connection again from the app that sent you here.");
  const [busy, setBusy] = useState<"" | "approve" | "deny" | "leaving">("");

  useEffect(() => {
    if (!id) return;
    supabase.auth.oauth.getAuthorizationDetails(id).then(({ data, error }) => {
      if (error || !data) { setErr(errText(error) || "This request has expired. Start the connection again from the app that sent you here."); return; }
      if ("authorization_id" in data) setD(data as Details);
      else { setBusy("leaving"); window.location.assign(data.redirect_url); }
    });
  }, [id]);

  const decide = async (approve: boolean) => {
    setBusy(approve ? "approve" : "deny"); setErr("");
    const { data, error } = approve
      ? await supabase.auth.oauth.approveAuthorization(id, { skipBrowserRedirect: true })
      : await supabase.auth.oauth.denyAuthorization(id, { skipBrowserRedirect: true });
    if (error || !data) { setErr(errText(error) || "That didn't go through. Try again."); setBusy(""); return; }
    setBusy("leaving");
    window.location.assign(data.redirect_url);
  };

  const app = d?.client.name || "This app";
  let host = "";
  try { host = d ? new URL(d.redirect_uri).host : ""; } catch { host = d?.redirect_uri || ""; }

  return (
    <AuthCard title={d ? `Connect ${app}?` : "Connect an app"}>
      {err ? <p className="err" role="alert" style={{ marginTop: 0 }}>{err}</p>
        : busy === "leaving" ? <p className="muted" style={{ marginTop: 0 }}>Taking you back to {app}.</p>
        : !d ? <Loading />
        : <>
          <p className="muted" style={{ marginTop: 0 }}>
            <b>{app}</b> wants to use MCA Procurement as <b>{access?.full_name || access?.email}</b>.
          </p>
          <p className="muted">
            It will see what you can see and can do what your role allows: look up projects, POs, invoices and reports,
            create POs, approve, issue and receive. Every rule in the app still applies, and everything it does is recorded under your name.
          </p>
          <p className="muted">After you answer, you go back to <b>{host}</b>. You can disconnect it any time from that app's settings.</p>
          <div style={{ display: "flex", gap: 8 }}>
            <button className="btn pri" disabled={!!busy} onClick={() => decide(true)}>{busy === "approve" ? "Connecting" : `Allow ${app}`}</button>
            <button className="btn" disabled={!!busy} onClick={() => decide(false)}>Don't allow</button>
          </div>
        </>}
      <p className="muted" style={{ fontSize: 13, marginBottom: 0, display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
        Not {access?.email}? <button className="btn ghost" onClick={signOut}>Sign out</button>
      </p>
    </AuthCard>
  );
}
