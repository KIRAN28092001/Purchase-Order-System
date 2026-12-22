import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { Shell } from "../components/Shell";
import { Badge, Empty, ErrorBox, Field, Icon, Loading, Modal, PageLoading, useToast } from "../components/ui";
import { AttachModal, DocumentsCard, fsize, openDoc, type Doc } from "../components/Documents";
import { useAuth } from "../lib/auth";
import { db, loadPeople, q, useLoad, type Compliance, type CostCode, type Profile, type Project, type Vendor, type WorkOrder,
  type WorkOrderLine, type WorkOrderSummary } from "../lib/data";
import { fdate, fdatetime, personName } from "../lib/format";
import { calcLine, centsOf, fmtCents, money } from "../lib/money";
import { docsFn, errText, rpc } from "../lib/supabase";

const GROUPS: [string, string, (w: WorkOrderSummary) => boolean][] = [
  ["all", "All", (w) => w.status !== "voided"],
  ["draft", "Drafts", (w) => w.status === "draft" || w.status === "declined"],
  ["sent", "Waiting to sign", (w) => w.status === "sent"],
  ["signed", "Signed", (w) => w.status === "signed"],
  ["completed", "Completed", (w) => w.status === "completed"],
  ["voided", "Voided", (w) => w.status === "voided"],
];

export function WOListPage() {
  const { can } = useAuth();
  const [sp, setSp] = useSearchParams();
  const group = sp.get("g") || "all";
  const text = sp.get("q") || "";
  const job = sp.get("job") || "";
  const setParam = (k: string, v: string) => { const n = new URLSearchParams(sp); if (v) n.set(k, v); else n.delete(k); setSp(n, { replace: true }); };
  const { data, error, loading, reload } = useLoad(
    () => q<WorkOrderSummary[]>(db.from("work_order_summary").select("*").order("created_at", { ascending: false })), []);
  const jobs = useMemo(() => [...new Set((data || []).map((w) => w.job_number))].sort(), [data]);
  const base = useMemo(() => {
    const t = text.trim().toLowerCase();
    return (data || []).filter((w) => (!job || w.job_number === job)
      && (!t || [w.wo_number, w.vendor_name, w.title, w.job_number, w.trade].some((x) => (x || "").toLowerCase().includes(t))));
  }, [data, text, job]);
  const rows = base.filter((GROUPS.find((g) => g[0] === group) || GROUPS[0])[2]);
  const counts = Object.fromEntries(GROUPS.map(([k, , fn]) => [k, base.filter(fn).length]));
  const total = rows.reduce((a, w) => a + centsOf(w.total), 0n);
  return (
    <Shell crumbs={[["Work Orders"]]}>
      <div className="ph">
        <div><h1>Work orders</h1><p>{rows.length} shown · {fmtCents(total)} in all</p></div>
        {can("wo.create") && <div className="acts"><Link to="/work-orders/new" className="btn pri"><Icon n="plus" />New work order</Link></div>}
      </div>
      <div className="card">
        <div className="toolbar">
          <div className="search2"><Icon n="search" /><input placeholder="WO number, subcontractor, title" aria-label="Filter work orders" value={text} onChange={(e) => setParam("q", e.target.value)} /></div>
          <select className="sel" aria-label="Job" value={job} onChange={(e) => setParam("job", e.target.value)}>
            <option value="">All jobs</option>{jobs.map((j) => <option key={j} value={j}>{j}</option>)}</select>
          <div className="sp" />
          <div className="seg">{GROUPS.map(([k, l]) => <button key={k} className={group === k ? "on" : ""} onClick={() => setParam("g", k === "all" ? "" : k)}>{l}{data && <> <span className="ct num">{counts[k]}</span></>}</button>)}</div>
        </div>
        {loading && !data ? <Loading /> : error ? <div className="card-b"><ErrorBox msg={error} retry={reload} /></div>
          : <WOTable rows={rows} empty={data?.length ? "No work orders match these filters." : "No work orders yet."} />}
      </div>
    </Shell>
  );
}

export function WOTable({ rows, empty, showJob = true, showSub = true }: { rows: WorkOrderSummary[]; empty: string; showJob?: boolean; showSub?: boolean }) {
  if (rows.length === 0) return <Empty>{empty}</Empty>;
  return (
    <div className="tw"><table className="t cards">
      <thead><tr><th>Work order</th>{showJob && <th>Job</th>}{showSub && <th>Subcontractor</th>}<th>Title</th><th>Status</th><th>Dates</th><th className="r">Total</th></tr></thead>
      <tbody>{rows.map((w) => (
        <tr key={w.id}>
          <td data-l="Work order"><Link className="idlink num" to={`/work-orders/${w.id}`}>{w.wo_number}</Link></td>
          {showJob && <td data-l="Job" className="num">{w.job_number}</td>}
          {showSub && <td data-l="Subcontractor">{w.vendor_name}{w.trade && <div className="faint" style={{ fontSize: 12 }}>{w.trade}</div>}</td>}
          <td data-l="Title" className="desc" style={{ whiteSpace: "normal", minWidth: 160 }}>{w.title}</td>
          <td data-l="Status"><Badge s={w.status} /></td>
          <td data-l="Dates" style={{ fontSize: 12.5 }}>{w.signed_at ? `Signed ${fdate(w.signed_at)}` : w.sent_at ? `Sent ${fdate(w.sent_at)}` : `Created ${fdate(w.created_at)}`}</td>
          <td data-l="Total" className="r num">{money(w.total)}</td>
        </tr>))}</tbody>
    </table></div>
  );
}

// ---------------------------------------------------------------------------
// New and edit
// ---------------------------------------------------------------------------
type LineForm = { key: string; description: string; quantity: string; unit: string; unit_price: string; cost_code_id: string };
const newKey = () => crypto.randomUUID();
const num = (v: number | string | null | undefined) => {
  if (v === null || v === undefined) return "";
  const s = String(v);
  return s.includes(".") ? s.replace(/0+$/, "").replace(/\.$/, "") : s;
};

export function WOFormPage() {
  const { id } = useParams();
  const [sp] = useSearchParams();
  const { data, error, loading, reload } = useLoad(async () => {
    const [projects, vendors, codes] = await Promise.all([
      q<Project[]>(db.from("projects").select("*").order("job_number")),
      q<Vendor[]>(db.from("vendors").select("*").eq("is_subcontractor", true).order("name")),
      q<CostCode[]>(db.from("cost_codes").select("*").order("sort_order").order("code")),
    ]);
    let existing: { wo: WorkOrder; lines: WorkOrderLine[]; docs: Doc[] } | null = null;
    if (id) {
      const wo = await q<WorkOrder>(db.from("work_orders").select("*").eq("id", id).single());
      if (!["draft", "declined"].includes(wo.status)) throw new Error("Only a draft or declined work order can be changed. Recall it first if it was sent.");
      const [exLines, docs] = await Promise.all([
        q<WorkOrderLine[]>(db.from("work_order_lines").select("*").eq("wo_id", id).order("line_no")),
        q<Doc[]>(db.from("documents").select("*").eq("entity_type", "work_order").eq("entity_id", id).eq("category", "signing_document").eq("status", "active").order("created_at")),
      ]);
      existing = { wo, lines: exLines, docs };
    }
    return { projects, vendors, codes, existing };
  }, [id]);
  const title = id ? (data?.existing ? `Edit ${data.existing.wo.wo_number}` : "Edit work order") : "New work order";
  return (
    <Shell crumbs={[["Work Orders", "/work-orders"], [title]]}>
      {loading && !data ? <Loading /> : error || !data ? <ErrorBox msg={error || "Could not load"} retry={reload} />
        : <WOForm key={data.existing?.wo.version ?? "new"} data={data} presetProject={sp.get("project") || ""} presetVendor={sp.get("vendor") || ""} />}
    </Shell>
  );
}

type FormData = { projects: Project[]; vendors: Vendor[]; codes: CostCode[]; existing: { wo: WorkOrder; lines: WorkOrderLine[]; docs: Doc[] } | null };
const SIGN_MAX_MB = 15;

function WOForm({ data, presetProject, presetVendor }: { data: FormData; presetProject: string; presetVendor: string }) {
  const nav = useNavigate();
  const toast = useToast();
  const ex = data.existing;
  const clientKey = useRef(newKey());
  const openProjects = data.projects.filter((p) => ["planning", "active"].includes(p.status) || p.id === ex?.wo.project_id);
  const subs = data.vendors.filter((v) => v.is_active || v.id === ex?.wo.vendor_id);
  const activeCodes = data.codes.filter((c) => c.is_active);
  const [projectId, setProjectId] = useState(ex?.wo.project_id || (openProjects.some((p) => p.id === presetProject) ? presetProject : ""));
  const [vendorId, setVendorId] = useState(ex?.wo.vendor_id || (subs.some((v) => v.id === presetVendor) ? presetVendor : ""));
  const [h, setH] = useState({
    title: ex?.wo.title || "", scope_of_work: ex?.wo.scope_of_work || "", start_date: ex?.wo.start_date || "",
    completion_date: ex?.wo.completion_date || "", payment_terms: ex?.wo.payment_terms || "", retainage_percent: ex ? num(ex.wo.retainage_percent) : "",
    site_contact: ex?.wo.site_contact || "", signer_name: ex?.wo.signer_name || "", signer_email: ex?.wo.signer_email || "", notes: ex?.wo.notes || "",
  });
  const blank = (): LineForm => ({ key: newKey(), description: "", quantity: "1", unit: "LS", unit_price: "", cost_code_id: "" });
  const [lines, setLines] = useState<LineForm[]>(ex ? ex.lines.map((l) => ({ key: l.id, description: l.description, quantity: num(l.quantity),
    unit: l.unit, unit_price: num(l.unit_price), cost_code_id: l.cost_code_id })) : [blank()]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const fileRef = useRef<HTMLInputElement>(null);
  const addFiles = (list: FileList | null) => {
    const picked = Array.from(list || []);
    const bad = picked.find((f) => f.type !== "application/pdf" && !/\.pdf$/i.test(f.name));
    if (bad) { setErr(`${bad.name} isn't a PDF. The document to sign must be a PDF.`); return; }
    const big = picked.find((f) => f.size > SIGN_MAX_MB * 1024 * 1024);
    if (big) { setErr(`${big.name} is over ${SIGN_MAX_MB} MB.`); return; }
    setErr(""); setFiles((cur) => [...cur, ...picked.filter((f) => !cur.some((c) => c.name === f.name && c.size === f.size))]);
    if (fileRef.current) fileRef.current.value = "";
  };
  const [compFor, setCompFor] = useState<{ vendor: string; comp: Compliance } | null>(null);
  const comp = compFor?.vendor === vendorId ? compFor.comp : null;

  useEffect(() => {
    let live = true;
    if (vendorId) rpc<Compliance>("vendor_compliance", { p_vendor: vendorId }).then((c) => { if (live) setCompFor({ vendor: vendorId, comp: c }); }).catch(() => {});
    return () => { live = false; };
  }, [vendorId]);

  const setHf = (k: keyof typeof h) => (e: { target: { value: string } }) => setH({ ...h, [k]: e.target.value });
  const setLine = (i: number, k: keyof LineForm, v: string) => setLines(lines.map((l, j) => (j === i ? { ...l, [k]: v } : l)));
  const pickVendor = (vid: string) => {
    setVendorId(vid);
    const v = data.vendors.find((x) => x.id === vid);
    if (v) setH((cur) => ({ ...cur, signer_name: cur.signer_name || v.contact_name || "", signer_email: cur.signer_email || v.email || "",
      payment_terms: cur.payment_terms || v.payment_terms || "" }));
  };
  const calc = useMemo(() => lines.map((l) => calcLine(l.quantity.replace(/,/g, ""), l.unit_price.replace(/,/g, "") || "0", "", "")), [lines]);
  const total = calc.reduce((a, c) => a + (c ? c.total : 0n), 0n);

  const check = (): string | null => {
    if (!projectId) return "Choose a job.";
    if (!vendorId) return "Choose a subcontractor.";
    if (h.title.trim().length < 2) return "Add a short title for the work.";
    if (h.start_date && h.completion_date && h.completion_date < h.start_date) return "Completion can't be before the start.";
    for (let i = 0; i < lines.length; i++) {
      if (!lines[i].description.trim()) return `Line ${i + 1} needs a description.`;
      if (!lines[i].cost_code_id) return `Line ${i + 1} needs a cost code.`;
      if (!calc[i]) return `Line ${i + 1}: check the quantity (more than 0) and unit price.`;
    }
    return null;
  };
  const save = async (thenSend: boolean) => {
    const bad = check();
    if (bad) { setErr(bad); return; }
    if (thenSend && files.length === 0 && !(ex?.docs.length)) { setErr("Add the document to sign (a PDF) before sending."); return; }
    setBusy(true); setErr("");
    try {
      const r = await rpc<{ id: string; wo_number: string }>("save_work_order", {
        p_id: ex?.wo.id || null, p_client_key: ex ? null : clientKey.current, p_project: ex ? null : projectId, p_vendor: vendorId,
        p_header: h, p_lines: lines.map((l) => ({ description: l.description, quantity: l.quantity.replace(/,/g, ""), unit: l.unit,
          unit_price: l.unit_price.replace(/,/g, "") || "0", cost_code_id: l.cost_code_id })),
        p_version: ex?.wo.version ?? null });
      // Then the documents to sign. The work order is saved either way; a failed upload can be retried on its page.
      let failed = "";
      for (const file of files) {
        const f = new window.FormData();
        f.set("file", file); f.set("entity_type", "work_order"); f.set("entity_id", r.id); f.set("category", "signing_document");
        try { await docsFn(f); } catch (e) { failed = `${file.name} wasn't uploaded: ${errText(e)}`; break; }
      }
      if (failed) { toast(`${r.wo_number} saved. ${failed}`, true); nav(`/work-orders/${r.id}`); return; }
      toast(`${r.wo_number} saved`);
      nav(`/work-orders/${r.id}${thenSend ? "?send=1" : ""}`);
    } catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  };

  const vendor = data.vendors.find((v) => v.id === vendorId);
  return (
    <>
      <div className="ph">
        <div><h1>{ex ? ex.wo.wo_number : "New work order"}</h1>
          <p>{ex ? "Changes save to this draft." : "The number is assigned when you first save: WO, then the job number, then the next number for that job."}</p></div>
        <div className="acts"><Link className="btn ghost" to={ex ? `/work-orders/${ex.wo.id}` : "/work-orders"}>Cancel</Link></div>
      </div>
      {data.vendors.length === 0 && <div className="callout amber" style={{ marginTop: 0, marginBottom: 16 }}>
        No vendors are marked as subcontractors yet. Open a vendor and use the Subcontractor button, then come back.</div>}
      <div className="grid g-7-5">
        <div>
          <section className="card fs">
            <div className="card-h"><h2><span className="n">1</span>Job and subcontractor</h2></div>
            <div className="card-b fg">
              <Field label="Job" req><select className="sel" style={{ width: "100%" }} value={projectId} disabled={Boolean(ex)} onChange={(e) => setProjectId(e.target.value)}>
                <option value="">Choose a job</option>{openProjects.map((p) => <option key={p.id} value={p.id}>{p.job_number} · {p.name}</option>)}</select></Field>
              <Field label="Subcontractor" req hint={vendor ? [vendor.trade, vendor.vendor_code].filter(Boolean).join(" · ") : undefined}>
                <select className="sel" style={{ width: "100%" }} value={vendorId} onChange={(e) => pickVendor(e.target.value)}>
                  <option value="">Choose a subcontractor</option>{subs.map((v) => <option key={v.id} value={v.id}>{v.name}{v.trade ? ` (${v.trade})` : ""}</option>)}</select></Field>
              <Field label="Title" req className="span2"><input className="inp" value={h.title} maxLength={300} onChange={setHf("title")} placeholder="The work, in a few words" /></Field>
              <Field label="Scope of work" className="span2" hint="What the subcontractor will do, what's included and what isn't. Printed on the work order.">
                <textarea className="inp" rows={7} value={h.scope_of_work} maxLength={20000} onChange={setHf("scope_of_work")} /></Field>
              <Field label="Start"><input className="inp" type="date" value={h.start_date} onChange={setHf("start_date")} /></Field>
              <Field label="Complete by"><input className="inp" type="date" value={h.completion_date} onChange={setHf("completion_date")} /></Field>
              <Field label="Payment terms"><input className="inp" value={h.payment_terms} maxLength={40} onChange={setHf("payment_terms")} /></Field>
              <Field label="Retainage %"><input className="inp r num" inputMode="decimal" value={h.retainage_percent} placeholder="0" onChange={setHf("retainage_percent")} /></Field>
              <Field label="Site contact"><input className="inp" value={h.site_contact} maxLength={200} onChange={setHf("site_contact")} placeholder="Name and phone" /></Field>
              <div />
            </div>
          </section>
          <section className="card fs">
            <div className="card-h"><h2><span className="n">2</span>Lines</h2>
              <div className="acts"><button className="btn sm" onClick={() => setLines([...lines, blank()])}><Icon n="plus" />Add line</button></div></div>
            {lines.map((l, i) => (
              <div className="li" key={l.key}>
                <div className="li-n">{i + 1}</div>
                <div className="li-g">
                  <div className="li-a" style={{ gridTemplateColumns: "minmax(0,2fr) minmax(0,1fr)" }}>
                    <Field label="Description" req><input className="inp" value={l.description} maxLength={500} onChange={(e) => setLine(i, "description", e.target.value)} /></Field>
                    <Field label="Cost code" req><select className="sel" style={{ width: "100%" }} aria-label={`Line ${i + 1} cost code`} value={l.cost_code_id} onChange={(e) => setLine(i, "cost_code_id", e.target.value)}>
                      <option value="">Cost code</option>{activeCodes.map((c) => <option key={c.id} value={c.id}>{c.code} {c.name}</option>)}</select></Field>
                  </div>
                  <div className="li-b" style={{ gridTemplateColumns: "repeat(3,minmax(0,1fr)) minmax(0,1.2fr)" }}>
                    <Field label="Qty"><input className="inp r num" inputMode="decimal" value={l.quantity} onChange={(e) => setLine(i, "quantity", e.target.value)} /></Field>
                    <Field label="Unit"><input className="inp" value={l.unit} maxLength={12} onChange={(e) => setLine(i, "unit", e.target.value.toUpperCase())} /></Field>
                    <Field label="Unit price"><input className="inp r num" inputMode="decimal" value={l.unit_price} placeholder="0.00" onChange={(e) => setLine(i, "unit_price", e.target.value)} /></Field>
                    <div className="f li-tot"><label className="r" style={{ textAlign: "right" }}>Line total</label><div className="lt num">{calc[i] ? fmtCents(calc[i]!.total) : <span className="faint">-</span>}</div></div>
                  </div>
                </div>
                <button className="iconbtn" aria-label={`Remove line ${i + 1}`} disabled={lines.length === 1} onClick={() => setLines(lines.filter((_, j) => j !== i))}><Icon n="trash" /></button>
              </div>))}
          </section>
          <section className="card fs">
            <div className="card-h"><h2><span className="n">3</span>Who signs</h2></div>
            <div className="card-b fg">
              <Field label="Signer name" hint="The person at the subcontractor who signs."><input className="inp" value={h.signer_name} maxLength={120} onChange={setHf("signer_name")} /></Field>
              <Field label="Signer email" hint="The signing link goes here."><input className="inp" type="email" value={h.signer_email} maxLength={200} onChange={setHf("signer_email")} /></Field>
              <div />
              <Field label="Internal notes" className="span2" hint="Not printed and not sent."><textarea className="inp" value={h.notes} maxLength={2000} onChange={setHf("notes")} /></Field>
            </div>
          </section>
          <section className="card fs">
            <div className="card-h"><h2><span className="n">4</span>Document to sign</h2></div>
            <div className="card-b">
              <p className="faint" style={{ margin: "0 0 10px", fontSize: 13 }}>The PDF the subcontractor signs, such as the subcontract agreement. It is attached to the signing email,
                and the signed copy is these pages with their signature added. Up to {SIGN_MAX_MB} MB each.</p>
              {(ex?.docs.length || files.length) ? <ul className="list" style={{ marginBottom: 10 }}>
                {ex?.docs.map((d) => <li key={d.id}><span className="docic" aria-hidden="true">PDF</span><div className="m"><div className="t1">{d.title || d.file_name}</div>
                  <div className="t2">{fsize(d.size_bytes)} · already uploaded</div></div></li>)}
                {files.map((f, i) => <li key={f.name + f.size}><span className="docic" aria-hidden="true">PDF</span><div className="m"><div className="t1">{f.name}</div>
                  <div className="t2">{fsize(f.size)} · uploads when you save</div></div>
                  <button type="button" className="btn sm ghost" onClick={() => setFiles(files.filter((_, j) => j !== i))}>Remove</button></li>)}
              </ul> : null}
              <input ref={fileRef} id="wo-sign-file" className="sr" type="file" accept="application/pdf,.pdf" multiple onChange={(e) => addFiles(e.target.files)} />
              <label htmlFor="wo-sign-file" className="btn"><Icon n="plus" />{files.length || ex?.docs.length ? "Add another PDF" : "Choose PDF"}</label>
            </div>
          </section>
        </div>
        <div>
          <div className="card card-b sum receipt">
            <h2>Summary</h2>
            <div className="row tot"><span>Total</span><span className="num">{fmtCents(total)}</span></div>
            {Number(h.retainage_percent) > 0 && <div className="row"><span>Retainage {Number(h.retainage_percent)}%</span><span className="num">{fmtCents((total * BigInt(Math.round(Number(h.retainage_percent) * 100))) / 10000n)}</span></div>}
            {err && <div className="err" role="alert" style={{ marginTop: 12 }}>{err}</div>}
            <div className="stack" style={{ marginTop: 14 }}>
              <button className="btn pri" style={{ justifyContent: "center" }} disabled={busy} onClick={() => save(true)}>{busy ? "Saving" : "Save and send for signature"}</button>
              <button className="btn" style={{ justifyContent: "center" }} disabled={busy} onClick={() => save(false)}>Save draft</button>
            </div>
            <div className="callout blue">Drafts don't count against the budget. A work order counts once it's sent.</div>
          </div>
          {vendor && <div style={{ marginTop: 16 }}><ComplianceCard vendor={vendor} comp={comp} /></div>}
        </div>
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// The subcontractor's documents
// ---------------------------------------------------------------------------
const COMP_TEXT: Record<string, string> = { current: "Current", missing: "Not on file", expired: "Expired", no_expiry: "No expiry date" };
export function ComplianceCard({ vendor, comp, link = true }: { vendor: Pick<Vendor, "id" | "name">; comp: Compliance | null; link?: boolean }) {
  return (
    <div className="card">
      <div className="card-h"><h2>Required documents</h2>{comp && <div className="acts"><Badge s={comp.ok ? "approved" : "rejected"} text={comp.ok ? "Ready to send" : "Can't send"} /></div>}</div>
      {!comp ? <Loading /> : (
        <ul className="list">{comp.items.map((i) => (
          <li key={i.kind}>
            <div className="m" style={{ minWidth: 0 }}><div className="t1">{i.label}</div>
              <div className="t2">{i.expires_on ? `${i.status === "expired" ? "Expired" : "Expires"} ${fdate(i.expires_on)}` : i.status === "current" ? "On file" : COMP_TEXT[i.status]}</div></div>
            <Badge s={i.status === "current" ? "approved" : "rejected"} text={COMP_TEXT[i.status]} />
          </li>))}</ul>)}
      <div className="card-b" style={{ paddingTop: 10 }}>
        <p className="faint" style={{ fontSize: 12.5, margin: 0 }}>A W-9, an insurance certificate and a license, none expired, must be on file before a work order can be sent.
          {" "}If one is missing or expired, the President, Vice President and the job's project manager are emailed.
          {link && <> Add documents on <Link to={`/vendors/${vendor.id}`}>{vendor.name}'s page</Link>.</>}</p>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Detail
// ---------------------------------------------------------------------------
type Actions = { edit?: boolean; send?: boolean; recall?: boolean; void?: boolean; complete?: boolean };
type Sig = { id: string; status: string; signer_name: string; signer_email: string; sent_by: string; sent_at: string; expires_at: string;
  viewed_at: string | null; view_count: number; signed_at: string | null; signed_name: string | null; signer_ip: string | null;
  declined_at: string | null; decline_reason: string | null; cancelled_at: string | null; cancel_reason: string | null;
  document_id: string | null; snapshot_sha256: string };
type History = { created_at: string; action: string; summary: string | null; actor_name: string | null };
const SIG_COLS = "id,status,signer_name,signer_email,sent_by,sent_at,expires_at,viewed_at,view_count,signed_at,signed_name,signer_ip,declined_at,decline_reason,cancelled_at,cancel_reason,document_id,snapshot_sha256";

export function WODetailPage() {
  const { id = "" } = useParams();
  const [sp, setSp] = useSearchParams();
  const toast = useToast();
  const [dialog, setDialog] = useState<null | "send" | "recall" | "void" | "complete" | "upload">(null);
  const { data, error, loading, reload } = useLoad(async () => {
    const wo = await q<WorkOrder>(db.from("work_orders").select("*").eq("id", id).single());
    const [lines, project, vendor, codes, people, sigs, actions, history, comp, pdfs] = await Promise.all([
      q<WorkOrderLine[]>(db.from("work_order_lines").select("*").eq("wo_id", id).order("line_no")),
      q<Project>(db.from("projects").select("*").eq("id", wo.project_id).single()),
      q<Vendor>(db.from("vendors").select("*").eq("id", wo.vendor_id).single()),
      q<CostCode[]>(db.from("cost_codes").select("*")),
      loadPeople(),
      q<Sig[]>(db.from("work_order_signatures").select(SIG_COLS).eq("wo_id", id).order("sent_at", { ascending: false })),
      rpc<Actions>("work_order_actions", { p_wo: id }),
      rpc<History[]>("work_order_history", { p_wo: id }),
      rpc<Compliance>("vendor_compliance", { p_vendor: wo.vendor_id }),
      q<Doc[]>(db.from("documents").select("*").eq("entity_type", "work_order").eq("entity_id", id)
        .in("category", ["work_order_pdf", "signing_document"]).eq("status", "active").order("created_at")),
    ]);
    return { wo, lines, project, vendor, codes: Object.fromEntries(codes.map((c) => [c.id, c])), people, sigs, actions, history, comp,
      pdf: pdfs.find((d) => d.category === "work_order_pdf") || null, toSign: pdfs.filter((d) => d.category === "signing_document") };
  }, [id]);

  useEffect(() => {
    if (data?.actions.send && sp.get("send")) { setDialog("send"); const n = new URLSearchParams(sp); n.delete("send"); setSp(n, { replace: true }); }
  }, [data, sp, setSp]);

  if (loading && !data) return <Shell crumbs={[["Work Orders", "/work-orders"], ["Loading"]]}><PageLoading /></Shell>;
  if (error || !data) return <Shell crumbs={[["Work Orders", "/work-orders"], ["Not found"]]}><ErrorBox msg={error || "Work order not found, or you don't have access to it."} /></Shell>;
  const { wo, lines, project, vendor, codes, people, sigs, actions, history, comp, pdf, toSign } = data;
  const openFile = (d: Doc) => openDoc(d.storage_path).catch((e) => toast(errText(e), true));
  const p = (uid?: string | null) => personName(people[uid || ""] as Profile | undefined) || "Unknown";
  const last = sigs[0];

  return (
    <Shell crumbs={[["Work Orders", "/work-orders"], [wo.wo_number]]}>
      <div className="ph">
        <div>
          <h1 className="num">{wo.wo_number}</h1>
          <p style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}><Badge s={wo.status} /> <Link to={`/vendors/${vendor.id}`}>{vendor.name}</Link> · <span>Created by {p(wo.created_by)}</span> · <Link to={`/projects/${project.id}`}>{project.job_number} {project.name}</Link></p>
        </div>
        <div className="acts no-print">
          {actions.edit && <Link className="btn" to={`/work-orders/${wo.id}/edit`}>Edit</Link>}
          {actions.send && <button className="btn pri" onClick={() => setDialog("send")}>Send for signature</button>}
          {actions.recall && <button className="btn" onClick={() => setDialog("recall")}>Recall</button>}
          {actions.complete && <button className="btn pri" onClick={() => setDialog("complete")}>Mark complete</button>}
          {pdf && <button className="btn" onClick={() => openDoc(pdf.storage_path).catch((e) => toast(errText(e), true))}>Signed PDF</button>}
          {actions.void && <button className="btn danger" onClick={() => setDialog("void")}>Void</button>}
          <button className="btn ghost" onClick={() => window.print()} title="Print"><Icon n="print" /></button>
        </div>
      </div>
      {wo.status === "voided" && <div className="callout red" style={{ marginTop: 0, marginBottom: 16 }}>Voided {fdatetime(wo.voided_at)}. {wo.void_reason}</div>}
      {wo.status === "declined" && last?.status === "declined" && <div className="callout red" style={{ marginTop: 0, marginBottom: 16 }}>
        {last.signer_name} declined it {fdatetime(last.declined_at)}: "{last.decline_reason}". Edit it and send it again, or void it.</div>}
      {wo.status === "sent" && last && <div className="callout blue" style={{ marginTop: 0, marginBottom: 16 }}>
        Waiting for {last.signer_name} ({last.signer_email}) to sign. {last.viewed_at ? `Opened ${fdatetime(last.viewed_at)}.` : "Not opened yet."} The link works until {fdate(last.expires_at)}.</div>}
      {["draft", "declined"].includes(wo.status) && !comp.ok && <div className="callout amber" style={{ marginTop: 0, marginBottom: 16 }}>
        {vendor.name} doesn't have all required documents current, so this can't be sent yet. See Required documents.</div>}

      <div className="grid g-doc">
        <div className="stack">
          <div className="card doc-card">
            <div className="card-h"><h2><span className="doc-no num">{wo.wo_number}</span>{wo.title}</h2><div className="acts"><Badge s={wo.status} /></div></div>
            <div className="card-b">
              <dl className="kv">
                <dt>Subcontractor</dt><dd>{vendor.name}{vendor.trade && <span className="faint"> · {vendor.trade}</span>}</dd>
                <dt>Start</dt><dd>{fdate(wo.start_date) || "Not set"}</dd>
                <dt>Complete by</dt><dd>{fdate(wo.completion_date) || "Not set"}</dd>
                <dt>Payment terms</dt><dd>{wo.payment_terms || vendor.payment_terms}</dd>
                <dt>Retainage</dt><dd>{Number(wo.retainage_percent) ? `${Number(wo.retainage_percent)}%` : "None"}</dd>
                <dt>Site contact</dt><dd>{wo.site_contact || "Not set"}</dd>
                <dt>Signer</dt><dd>{[wo.signer_name, wo.signer_email].filter(Boolean).join(" · ") || "Not set"}</dd>
                {wo.notes && <><dt>Internal notes</dt><dd style={{ whiteSpace: "pre-line" }}>{wo.notes}</dd></>}
              </dl>
            </div>
          </div>
          {wo.scope_of_work && <div className="card doc-card"><div className="card-h"><h2>Scope of work</h2></div>
            <div className="card-b" style={{ whiteSpace: "pre-line", fontSize: 13.5, lineHeight: 1.55 }}>{wo.scope_of_work}</div></div>}
          <div className="card no-print">
            <div className="card-h"><h2>Document to sign</h2>
              {actions.edit && <div className="acts no-print"><button className="btn sm" onClick={() => setDialog("upload")}><Icon n="plus" />Upload PDF</button></div>}</div>
            {toSign.length === 0 ? <div className="empty">{actions.edit
              ? "Upload the PDF the subcontractor should sign. It is attached to the signing email, and their signature is added to it."
              : "No document was uploaded."}</div> : (
              <ul className="list">{toSign.map((d) => (
                <li key={d.id}>
                  <span className="docic" aria-hidden="true">PDF</span>
                  <div className="m" style={{ minWidth: 0 }}>
                    <div className="t1"><a href="#" className="idlink" onClick={(e) => { e.preventDefault(); openFile(d); }}>{d.title || d.file_name}</a></div>
                    <div className="t2">{fsize(d.size_bytes)} · added {fdate(d.created_at)}{d.uploaded_by && people[d.uploaded_by] && <> by {p(d.uploaded_by)}</>}</div>
                  </div>
                </li>))}</ul>)}
            {toSign.length > 0 && !actions.edit && wo.status !== "draft" && <p className="faint" style={{ fontSize: 12.5, margin: 0, padding: "0 16px 14px" }}>
              This is what was sent for signature. To change it, recall the work order first.</p>}
          </div>
          <div className="card doc-card">
            <div className="card-h"><h2>Lines</h2><div className="acts"><span className="faint num">{lines.length} {lines.length === 1 ? "line" : "lines"}</span></div></div>
            <div className="tw"><table className="t cards">
              <thead><tr><th>#</th><th>Description</th><th>Cost code</th><th className="r">Qty</th><th className="r">Unit price</th><th className="r">Total</th></tr></thead>
              <tbody>{lines.map((l) => (
                <tr key={l.id}>
                  <td data-l="#" className="num">{l.line_no}</td>
                  <td data-l="Description" className="desc" style={{ whiteSpace: "normal", minWidth: 180 }}>{l.description}</td>
                  <td data-l="Cost code">{codes[l.cost_code_id]?.code}</td>
                  <td data-l="Qty" className="r num">{Number(l.quantity).toLocaleString("en-US", { maximumFractionDigits: 4 })} {l.unit}</td>
                  <td data-l="Unit price" className="r num">${Number(l.unit_price).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 4 })}</td>
                  <td data-l="Total" className="r num"><b>{money(l.line_total)}</b></td>
                </tr>))}</tbody>
            </table></div>
            <div className="card-b sum" style={{ position: "static", maxWidth: 360, marginLeft: "auto" }}>
              <div className="row tot"><span>Total</span><span className="num">{money(wo.total)}</span></div>
            </div>
          </div>
          <div className="no-print"><DocumentsCard filter={{ entity_type: "work_order", entity_id: wo.id }} people={people} labels={{}} reloadKey={data}
            targets={[{ entity_type: "work_order", entity_id: wo.id, label: wo.wo_number }]} onChanged={reload}
            note="The signed work order is stored here when the subcontractor signs. It can't be changed or removed." /></div>
        </div>
        <div className="stack no-print">
          <ComplianceCard vendor={vendor} comp={comp} />
          <div className="card">
            <div className="card-h"><h2>Signing</h2></div>
            {sigs.length === 0 ? <div className="empty">Not sent yet.</div> : (
              <ul className="list">{sigs.map((s) => (
                <li key={s.id} style={{ alignItems: "flex-start" }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="t1">{s.signer_name} · {s.signer_email}</div>
                    <div className="t2">Sent {fdatetime(s.sent_at)} by {p(s.sent_by)}</div>
                    {s.viewed_at && <div className="t2">Opened {fdatetime(s.viewed_at)}{s.view_count > 1 ? `, ${s.view_count} times` : ""}</div>}
                    {s.signed_at && <div className="t2">Signed {fdatetime(s.signed_at)} as "{s.signed_name}"{s.signer_ip ? ` from ${s.signer_ip}` : ""}</div>}
                    {s.declined_at && <div className="t2">Declined {fdatetime(s.declined_at)}: "{s.decline_reason}"</div>}
                    {s.cancelled_at && <div className="t2">Withdrawn {fdatetime(s.cancelled_at)}: {s.cancel_reason}</div>}
                    {s.status === "pending" && <div className="t2">Link works until {fdate(s.expires_at)}</div>}
                  </div>
                  <Badge s={s.status === "pending" ? (new Date(s.expires_at) < new Date() ? "skipped" : "sent") : s.status}
                    text={s.status === "pending" ? (new Date(s.expires_at) < new Date() ? "Link expired" : "Waiting") : undefined} />
                </li>))}</ul>)}
          </div>
          <div className="card">
            <div className="card-h"><h2>History</h2></div>
            <div className="card-b">
              {history.length === 0 ? <div className="faint">No history yet.</div> : (
                <ul className="timeline">{[...history].reverse().map((x, i) => (
                  <li key={i}><div><b>{x.summary || x.action}</b></div><div className="faint">{x.actor_name || "Subcontractor"} · {fdatetime(x.created_at)}</div></li>))}</ul>)}
            </div>
          </div>
        </div>
      </div>
      {dialog === "upload" && <AttachModal only="signing_document" targets={[{ entity_type: "work_order", entity_id: wo.id, label: wo.wo_number }]}
        onClose={() => setDialog(null)} onDone={(n) => { setDialog(null); toast(`${n} uploaded`); reload(); }} />}
      {dialog === "send" && <SendModal wo={wo} vendor={vendor} comp={comp} toSign={toSign} onClose={() => setDialog(null)} onDone={() => { setDialog(null); reload(); }} />}
      {(dialog === "recall" || dialog === "void" || dialog === "complete") && <ActionModal kind={dialog} wo={wo} onClose={() => setDialog(null)} onDone={() => { setDialog(null); reload(); }} />}
    </Shell>
  );
}

const listNames = (n: string[]) => n.length < 2 ? n.join("") : `${n.slice(0, -1).join(", ")} and ${n[n.length - 1]}`;

function SendModal({ wo, vendor, comp, toSign, onClose, onDone }: { wo: WorkOrder; vendor: Vendor; comp: Compliance; toSign: Doc[]; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [name, setName] = useState(wo.signer_name || vendor.contact_name || "");
  const [email, setEmail] = useState(wo.signer_email || vendor.email || "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [blocked, setBlocked] = useState<{ problems: string[]; notified: string[] } | null>(null);
  const send = async () => {
    setBusy(true); setErr("");
    try {
      const r = await rpc<{ sent: boolean; problems?: string[]; notified?: string[]; signer_email?: string }>("send_work_order",
        { p_wo: wo.id, p_signer_name: name.trim(), p_signer_email: email.trim() });
      if (r.sent) { toast(`Sent to ${r.signer_email} for signature`); onDone(); }
      else setBlocked({ problems: r.problems || [], notified: r.notified || [] });
    } catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  };
  if (toSign.length === 0) return (
    <Modal title={`Send ${wo.wo_number} for signature`} onClose={onClose} footer={<button className="btn pri" onClick={onClose}>Close</button>}>
      <p style={{ margin: 0 }}>Upload the document to sign first. Use <b>Upload PDF</b> in the Document to sign section on this page.</p>
    </Modal>);
  if (blocked) return (
    <Modal title={`${wo.wo_number} wasn't sent`} onClose={onDone} footer={<><Link className="btn" to={`/vendors/${vendor.id}`}>Open {vendor.name}</Link><button className="btn pri" onClick={onDone}>Close</button></>}>
      <div className="err" role="alert" style={{ marginBottom: 12 }}>{vendor.name} has no active documentation for:</div>
      <ul style={{ margin: "0 0 12px", paddingLeft: 18 }}>{blocked.problems.map((x) => <li key={x}>{x}</li>)}</ul>
      <p className="muted" style={{ margin: 0 }}>{blocked.notified.length
        ? `${listNames(blocked.notified)} ${blocked.notified.length === 1 ? "was" : "were"} emailed that this documentation isn't current.`
        : "No President, Vice President or project manager is set up to be emailed, so nobody was told."} Nothing went to the subcontractor.</p>
    </Modal>);
  return (
    <Modal title={`Send ${wo.wo_number} for signature`} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn pri" disabled={busy || name.trim().length < 2 || !email.includes("@")} onClick={send}>{busy ? "Sending" : "Send"}</button></>}>
      <p className="muted" style={{ marginTop: 0 }}>The signer gets an email with {toSign.length === 1 ? `${toSign[0].title || toSign[0].file_name} attached` : `${toSign.length} documents attached`} and a private link. They review it, then sign or decline online. The total, {money(wo.total)}, counts against the job budget from now on.</p>
      {!comp.ok && <div className="callout amber" style={{ marginTop: 0, marginBottom: 12 }}>Some required documents aren't current. If you send, it will be stopped and the President, Vice President and project manager will be emailed.</div>}
      <div className="stack">
        <Field label="Signer name" req><input className="inp" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="Signer email" req><input className="inp" type="email" value={email} maxLength={200} onChange={(e) => setEmail(e.target.value)} /></Field>
      </div>
      {err && <div className="err" role="alert" style={{ marginTop: 12 }}>{err}</div>}
    </Modal>
  );
}

function ActionModal({ kind, wo, onClose, onDone }: { kind: "recall" | "void" | "complete"; wo: WorkOrder; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const D = {
    recall: { title: `Recall ${wo.wo_number}`, btn: "Recall", ask: "Reason", note: "The signing link stops working and the work order goes back to draft. It stops counting against the budget.", danger: false },
    void: { title: `Void ${wo.wo_number}`, btn: "Void", ask: "Reason", note: "Voiding removes it from the budget. Any open signing link stops working. The number is never reused.", danger: true },
    complete: { title: `Mark ${wo.wo_number} complete`, btn: "Mark complete", ask: "", note: "Use this once the work is done. It stays in the budget as committed.", danger: false },
  }[kind];
  const run = async () => {
    setBusy(true); setErr("");
    try {
      if (kind === "recall") await rpc("recall_work_order", { p_wo: wo.id, p_reason: text.trim() });
      else if (kind === "void") await rpc("void_work_order", { p_wo: wo.id, p_reason: text.trim() });
      else await rpc("complete_work_order", { p_wo: wo.id });
      toast({ recall: "Recalled to draft", void: "Work order voided", complete: "Marked complete" }[kind]);
      onDone();
    } catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  };
  return (
    <Modal title={D.title} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Cancel</button><button className={`btn ${D.danger ? "danger" : "pri"}`} disabled={busy || (Boolean(D.ask) && text.trim().length < 2)} onClick={run}>{busy ? "Working" : D.btn}</button></>}>
      <p className="muted" style={{ marginTop: 0 }}>{D.note}</p>
      {D.ask && <Field label={D.ask} req><textarea className="inp" value={text} maxLength={2000} onChange={(e) => setText(e.target.value)} autoFocus /></Field>}
      {err && <div className="err" role="alert" style={{ marginTop: 12 }}>{err}</div>}
    </Modal>
  );
}
