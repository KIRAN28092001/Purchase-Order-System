import { useCallback, useEffect, useRef, useState } from "react";
import { fdate, fdatetime } from "../lib/format";
import { money } from "../lib/money";

// The page a subcontractor opens from the emailed link. No account: the token after # in the
// link is the only credential, and it never reaches a server log because browsers don't send
// the part after #. Everything goes through the work-order-sign Edge Function.

const URL_ = import.meta.env.VITE_SUPABASE_URL as string;
const KEY = import.meta.env.VITE_SUPABASE_ANON_KEY as string;

type Line = { line_no: number; description: string; quantity: number; unit: string; unit_price: number; line_total: number; cost_code: string | null };
type View = {
  state: "pending" | "signed" | "declined" | "cancelled" | "expired"; signer_name: string; signer_email: string; sent_at: string;
  expires_at: string; signed_at: string | null; signed_name: string | null; declined_at: string | null; has_pdf: boolean;
  document: {
    company: { name?: string; address?: string; phone?: string; email?: string } | null; terms: string | null;
    work_order: { wo_number: string; title: string; scope_of_work: string | null; start_date: string | null; completion_date: string | null;
      payment_terms: string | null; retainage_percent: number; site_contact: string | null; total: number; project_manager: string | null; issued_by: string | null };
    project: { job_number: string; name: string; location: string | null; client_name: string | null };
    subcontractor: { name: string; trade: string | null; address: string | null };
    lines: Line[];
    documents?: { id: string; file_name: string; title: string | null; size: number }[];
  };
};

async function call<T>(body: Record<string, unknown>): Promise<T> {
  let r: Response;
  try {
    r = await fetch(`${URL_}/functions/v1/work-order-sign`, { method: "POST", headers: { "content-type": "application/json", apikey: KEY }, body: JSON.stringify(body) });
  } catch { throw new Error("Can't reach the server. Check your connection and try again."); }
  if ((body.action === "pdf" || body.action === "document") && r.ok) return (await r.blob()) as T;
  const out = await r.json().catch(() => ({ message: `The server answered ${r.status}` }));
  if (!r.ok) throw new Error(out.message || "Something went wrong");
  return out as T;
}

export function SignPage() {
  const token = window.location.hash.replace(/^#/, "").trim().toLowerCase();
  const [view, setView] = useState<View | null>(null);
  const [err, setErr] = useState("");
  const load = useCallback(async () => {
    setErr("");
    try { setView(await call<View>({ action: "view", token })); } catch (e) { setErr((e as Error).message); }
  }, [token]);
  const whole = /^[0-9a-f]{64}$/.test(token);
  useEffect(() => {
    document.title = "Review and sign";
    if (whole) load();
  }, [load, whole]);
  const shown = whole ? err : "This link isn't complete. Open it again from the email, or copy all of it.";

  return (
    <div className="signwrap">
      <header className="signbar"><div className="logo">MCA</div><b>{view?.document.company?.name || "Work order"}</b><span className="faint">Review and sign</span></header>
      <main className="signmain">
        {shown ? <div className="card card-b"><h1 className="signh">This link can't be opened</h1><div className="err" role="alert">{shown}</div></div>
          : !view ? <div className="loading"><span className="spin" aria-label="Loading" /></div>
          : <Body view={view} token={token} reload={load} />}
      </main>
    </div>
  );
}

function Body({ view, token, reload }: { view: View; token: string; reload: () => void }) {
  const d = view.document, wo = d.work_order;
  const [done, setDone] = useState<null | "signed" | "declined">(null);
  const state = done || view.state;
  return (
    <>
      {state === "signed" && <Signed view={view} token={token} />}
      {state === "declined" && <div className="callout amber" style={{ marginTop: 0, marginBottom: 16 }}>You declined this work order{view.declined_at ? ` on ${fdate(view.declined_at)}` : ""}. {d.company?.name || "The company"} has been told.</div>}
      {state === "cancelled" && <div className="callout amber" style={{ marginTop: 0, marginBottom: 16 }}>{d.company?.name || "The company"} withdrew this work order, so it can't be signed here. Ask them if you weren't expecting this.</div>}
      {state === "expired" && <div className="callout amber" style={{ marginTop: 0, marginBottom: 16 }}>This link expired on {fdate(view.expires_at)}. Ask {d.company?.name || "the sender"} for a new one.</div>}
      <article className="card signdoc">
        <div className="card-b">
          <div className="signtop">
            <div><div className="eyebrow">Work order</div><h1 className="signh num">{wo.wo_number}</h1><p className="muted" style={{ margin: 0 }}>{wo.title}</p></div>
            <div className="signco">
              <div><b>{d.company?.name}</b></div>
              {d.company?.address && <div style={{ whiteSpace: "pre-line" }}>{d.company.address}</div>}
              <div>{[d.company?.phone, d.company?.email].filter(Boolean).join(" · ")}</div>
            </div>
          </div>
          <div className="grid g-2" style={{ marginTop: 18 }}>
            <dl className="kv">
              <dt>Subcontractor</dt><dd>{d.subcontractor.name}{d.subcontractor.trade && <span className="faint"> · {d.subcontractor.trade}</span>}</dd>
              <dt>Job</dt><dd>{d.project.job_number} {d.project.name}{d.project.location && <div className="faint">{d.project.location}</div>}</dd>
              {wo.site_contact && <><dt>Site contact</dt><dd>{wo.site_contact}</dd></>}
              {wo.project_manager && <><dt>Project manager</dt><dd>{wo.project_manager}</dd></>}
            </dl>
            <dl className="kv">
              <dt>Start</dt><dd>{fdate(wo.start_date) || "Not set"}</dd>
              <dt>Complete by</dt><dd>{fdate(wo.completion_date) || "Not set"}</dd>
              <dt>Payment terms</dt><dd>{wo.payment_terms || "Not set"}</dd>
              <dt>Retainage</dt><dd>{Number(wo.retainage_percent) ? `${Number(wo.retainage_percent)}%` : "None"}</dd>
            </dl>
          </div>
          {(d.documents?.length ?? 0) > 0 && <DocsToSign token={token} docs={d.documents!} live={view.state === "pending" || view.state === "signed" || view.state === "declined"} />}
          {wo.scope_of_work && <><h2 className="signh2">Scope of work</h2><div style={{ whiteSpace: "pre-line", lineHeight: 1.55 }}>{wo.scope_of_work}</div></>}
          <h2 className="signh2">Lines</h2>
          <div className="tw"><table className="t cards">
            <thead><tr><th>#</th><th>Description</th><th className="r">Qty</th><th className="r">Unit price</th><th className="r">Total</th></tr></thead>
            <tbody>{d.lines.map((l) => (
              <tr key={l.line_no}>
                <td data-l="#" className="num">{l.line_no}</td>
                <td data-l="Description" className="desc" style={{ whiteSpace: "normal" }}>{l.description}</td>
                <td data-l="Qty" className="r num">{Number(l.quantity).toLocaleString("en-US", { maximumFractionDigits: 4 })} {l.unit}</td>
                <td data-l="Unit price" className="r num">${Number(l.unit_price).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 4 })}</td>
                <td data-l="Total" className="r num"><b>{money(l.line_total)}</b></td>
              </tr>))}</tbody>
          </table></div>
          <div className="sum" style={{ maxWidth: 320, marginLeft: "auto" }}><div className="row tot"><span>Total</span><span className="num">{money(wo.total)}</span></div></div>
          {d.terms && <><h2 className="signh2">Terms and conditions</h2><div className="signterms">{d.terms}</div></>}
        </div>
      </article>
      {state === "pending" && <SignForm view={view} token={token} onDone={(s) => { setDone(s); if (s === "signed") reload(); }} />}
    </>
  );
}

function Signed({ view, token }: { view: View; token: string }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const download = async () => {
    setBusy(true); setErr("");
    try {
      const blob = await call<Blob>({ action: "pdf", token });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob); a.download = `${view.document.work_order.wo_number}-signed.pdf`;
      document.body.append(a); a.click(); a.remove();
      window.setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className="card card-b" style={{ marginBottom: 16 }}>
      <h2 className="signh2" style={{ marginTop: 0 }}>Signed. Thank you.</h2>
      <p style={{ marginTop: 0 }}>{view.signed_name ? `${view.signed_name} signed ` : "You signed "}{view.document.work_order.wo_number}{view.signed_at ? ` on ${fdatetime(view.signed_at)}` : ""}.
        {" "}A copy of the signed work order is also on its way to {view.signer_email}.</p>
      <button className="btn pri" disabled={busy} onClick={download}>{busy ? "Getting it" : "Download the signed copy"}</button>
      {err && <div className="err" role="alert" style={{ marginTop: 12 }}>{err}</div>}
    </div>
  );
}

function SignForm({ view, token, onDone }: { view: View; token: string; onDone: (s: "signed" | "declined") => void }) {
  const [name, setName] = useState(view.signer_name);
  const [agree, setAgree] = useState(false);
  const [drawn, setDrawn] = useState(false);
  const [declining, setDeclining] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const pad = useRef<HTMLCanvasElement>(null);
  const last = useRef<{ x: number; y: number } | null>(null);

  const ctx = () => {
    const c = pad.current!; const g = c.getContext("2d")!;
    g.lineWidth = 2.4 * (c.width / c.clientWidth); g.lineCap = "round"; g.lineJoin = "round"; g.strokeStyle = "#141b2d";
    return g;
  };
  const at = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect(), c = e.currentTarget;
    return { x: (e.clientX - r.left) * (c.width / r.width), y: (e.clientY - r.top) * (c.height / r.height) };
  };
  const clear = () => { const c = pad.current!; c.getContext("2d")!.clearRect(0, 0, c.width, c.height); setDrawn(false); };
  // For anyone who can't draw it: the typed name, written into the pad.
  const typeIt = () => {
    if (name.trim().length < 2) { setErr("Type your full name first."); return; }
    clear();
    const c = pad.current!, g = ctx();
    g.fillStyle = "#141b2d"; g.textBaseline = "middle";
    let size = c.height * 0.5;
    g.font = `italic ${size}px Fraunces Variable, Georgia, serif`;
    while (g.measureText(name.trim()).width > c.width * 0.9 && size > 12) { size -= 2; g.font = `italic ${size}px Fraunces Variable, Georgia, serif`; }
    g.fillText(name.trim(), c.width * 0.05, c.height / 2);
    setDrawn(true); setErr("");
  };

  const sign = async () => {
    setErr("");
    if (name.trim().length < 2) { setErr("Type your full name."); return; }
    if (!drawn) { setErr("Draw your signature in the box, or use your typed name."); return; }
    if (!agree) { setErr("Tick the box to agree to sign electronically."); return; }
    setBusy(true);
    try {
      await call({ action: "sign", token, name: name.trim(), signature: pad.current!.toDataURL("image/png"), agree: true });
      onDone("signed");
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const decline = async () => {
    setErr(""); setBusy(true);
    try { await call({ action: "decline", token, reason: reason.trim() }); onDone("declined"); }
    catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };

  return (
    <section className="card card-b signform" aria-labelledby="sign-h">
      <h2 id="sign-h" className="signh2" style={{ marginTop: 0 }}>{declining ? "Decline this work order" : "Sign"}</h2>
      {declining ? <>
        <label className="lbl" htmlFor="why">Why are you declining? {view.document.company?.name || "They"} will see this.</label>
        <textarea id="why" className="inp" rows={4} maxLength={2000} value={reason} onChange={(e) => setReason(e.target.value)} />
        <div className="signacts">
          <button className="btn" onClick={() => setDeclining(false)}>Back</button>
          <button className="btn danger" disabled={busy || reason.trim().length < 2} onClick={decline}>{busy ? "Sending" : "Decline"}</button>
        </div>
      </> : <>
        <p className="muted" style={{ marginTop: 0 }}>Sent to {view.signer_name} ({view.signer_email}) on {fdate(view.sent_at)}. This link works until {fdate(view.expires_at)}.</p>
        <label className="lbl" htmlFor="nm">Your full name</label>
        <input id="nm" className="inp" value={name} maxLength={120} autoComplete="name" onChange={(e) => setName(e.target.value)} />
        <div className="lbl" id="pad-l" style={{ marginTop: 14 }}>Your signature</div>
        <canvas ref={pad} className="sigpad" width={1040} height={300} role="img" aria-labelledby="pad-l"
          aria-describedby="pad-h"
          onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); last.current = at(e); }}
          onPointerMove={(e) => {
            if (!last.current) return;
            const p = at(e), g = ctx();
            g.beginPath(); g.moveTo(last.current.x, last.current.y); g.lineTo(p.x, p.y); g.stroke();
            last.current = p; setDrawn(true);
          }}
          onPointerUp={() => { last.current = null; }} onPointerCancel={() => { last.current = null; }} />
        <div id="pad-h" className="hint">Draw with your mouse, finger or stylus. Or use your typed name.</div>
        <div className="signacts" style={{ justifyContent: "flex-start", marginTop: 8 }}>
          <button className="btn sm" onClick={typeIt}>Use my typed name</button>
          <button className="btn sm ghost" onClick={clear}>Clear</button>
        </div>
        <label className="check" style={{ marginTop: 14, alignItems: "flex-start" }}>
          <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} />
          <span>{(view.document.documents?.length ?? 0) > 0 && <>I have read the {view.document.documents!.length === 1 ? "document" : "documents"} above. </>}I agree to sign this work order electronically. My typed name and signature have the same effect as signing a paper copy,
            for {view.document.subcontractor.name}.</span>
        </label>
        <div className="signacts">
          <button className="btn ghost" onClick={() => { setDeclining(true); setErr(""); }}>Decline</button>
          <button className="btn pri" disabled={busy} onClick={sign}>{busy ? "Signing" : `Sign for ${money(view.document.work_order.total)}`}</button>
        </div>
        <p className="faint" style={{ fontSize: 12, margin: "12px 0 0" }}>When you sign, the time, your IP address and browser are recorded with your signature on the signed copy.</p>
      </>}
      {err && <div className="err" role="alert" style={{ marginTop: 12 }}>{err}</div>}
    </section>
  );
}

// The documents sent for signing. They open in a new tab; the same files are attached to the email.
function DocsToSign({ token, docs, live }: { token: string; docs: NonNullable<View["document"]["documents"]>; live: boolean }) {
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const open = async (id: string, name: string) => {
    setBusy(id); setErr("");
    const w = window.open("", "_blank");
    try {
      const blob = await call<Blob>({ action: "document", token, document_id: id });
      const url = URL.createObjectURL(new Blob([blob], { type: "application/pdf" }));
      if (w) w.location.href = url;
      else { const a = document.createElement("a"); a.href = url; a.download = name; a.click(); }
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (e) { w?.close(); setErr(e instanceof Error ? e.message : String(e)); } finally { setBusy(""); }
  };
  return (
    <>
      <h2 className="signh2">{docs.length === 1 ? "Document to sign" : "Documents to sign"}</h2>
      <ul className="signdocs">{docs.map((x) => (
        <li key={x.id}>
          <span className="docic" aria-hidden="true">PDF</span>
          <span className="m">{x.title || x.file_name}<span className="faint"> · {x.size < 1048576 ? `${Math.max(1, Math.round(x.size / 1024))} KB` : `${(x.size / 1048576).toFixed(1)} MB`}</span></span>
          {live && <button className="btn sm" disabled={busy === x.id} onClick={() => open(x.id, x.file_name)}>{busy === x.id ? "Opening" : "Open"}</button>}
        </li>))}</ul>
      <p className="faint" style={{ fontSize: 12.5, margin: "6px 0 0" }}>{docs.length === 1 ? "It is" : "They are"} also attached to the email you got. Your signature is added to {docs.length === 1 ? "it" : "them"}, followed by the work order summary below.</p>
      {err && <div className="err" role="alert" style={{ marginTop: 8 }}>{err}</div>}
    </>
  );
}
