import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { Shell } from "../components/Shell";
import { ErrorBox, Field, Icon, Loading, useToast } from "../components/ui";
import { useAuth } from "../lib/auth";
import { db, loadPeople, q, useLoad, type CostCode, type Department, type Line, type Profile, type Project, type Revision, type Vendor } from "../lib/data";
import { personName, revLabel, today } from "../lib/format";
import { calcLine, fmtCents, toCents } from "../lib/money";
import { errText, rpc } from "../lib/supabase";

type LineForm = { key: string; line_key: string; item_code: string; description: string; quantity: string; unit: string; unit_price: string;
  discount_percent: string; tax_percent: string; cost_code_id: string };

const num = (v: number | string | null | undefined) => {
  if (v === null || v === undefined) return "";
  const s = String(v);
  return s.includes(".") ? s.replace(/0+$/, "").replace(/\.$/, "") : s;
};
const newKey = () => crypto.randomUUID();

export function POFormPage() {
  const { id } = useParams();
  const [sp] = useSearchParams();
  const editing = Boolean(id);
  const { access } = useAuth();

  const { data, error, loading, reload } = useLoad(async () => {
    const [projects, vendors, codes, depts, people, taxSetting] = await Promise.all([
      q<Project[]>(db.from("projects").select("*").order("job_number")),
      q<Vendor[]>(db.from("vendors").select("*").order("name")),
      q<CostCode[]>(db.from("cost_codes").select("*").order("sort_order").order("code")),
      q<Department[]>(db.from("departments").select("*").order("name")),
      loadPeople(),
      q<{ value: unknown }[]>(db.from("app_settings").select("value").eq("key", "default_tax_percent")),
    ]);
    let existing: FormData["existing"] = null;
    if (id) {
      const po = await q<PoHead>(
        db.from("purchase_orders").select("id,po_number,project_id,vendor_id,department_id,requested_by").eq("id", id).single());
      const revs = await q<Revision[]>(db.from("po_revisions").select("*").eq("po_id", id).in("status", ["draft", "revision_requested"]));
      if (revs.length === 0) throw new Error("This PO has no editable draft. It may be under review or already approved.");
      const [lines, rcv] = await Promise.all([
        q<Line[]>(db.from("po_lines").select("*").eq("revision_id", revs[0].id).order("line_no")),
        q<{ line_key: string; net_qty: number }[]>(db.from("po_receiving").select("line_key,net_qty").eq("po_id", id)),
      ]);
      existing = { po, rev: revs[0], lines, received: Object.fromEntries(rcv.map((r) => [r.line_key, Number(r.net_qty)])) };
    }
    const out: FormData = { projects, vendors, codes, depts, people, defaultTax: num((taxSetting[0]?.value as string | number) ?? 0), existing };
    return out;
  }, [id]);

  const title = editing ? (data?.existing ? `Edit ${data.existing.po.po_number}` : "Edit PO") : "New purchase order";
  return (
    <Shell crumbs={[["Purchase Orders", "/purchase-orders"], [title]]}>
      {loading && !data ? <Loading /> : error || !data ? <ErrorBox msg={error || "Could not load"} retry={reload} />
        : <Form key={data.existing?.rev.version ?? "new"} data={data} me={access!.user_id} presetProject={sp.get("project") || ""} />}
    </Shell>
  );
}

type PoHead = { id: string; po_number: string; project_id: string; vendor_id: string; department_id: string | null; requested_by: string };
type FormData = { projects: Project[]; vendors: Vendor[]; codes: CostCode[]; depts: Department[]; people: Record<string, Profile>;
  defaultTax: string; existing: null | { po: PoHead; rev: Revision; lines: Line[]; received: Record<string, number> } };

function Form({ data, me, presetProject }: { data: FormData; me: string; presetProject: string }) {
  const nav = useNavigate();
  const toast = useToast();
  const ex = data.existing;
  const isRevision = Boolean(ex && ex.rev.revision_no > 0);
  const clientKey = useRef(newKey());
  const version = useRef(ex?.rev.version ?? 0);

  const openProjects = data.projects.filter((p) => ["planning", "active"].includes(p.status) || p.id === ex?.po.project_id);
  const activeVendors = data.vendors.filter((v) => v.is_active || v.id === ex?.po.vendor_id);
  const activeCodes = data.codes.filter((c) => c.is_active);
  const people = Object.values(data.people).filter((p) => p.is_active);

  const [projectId, setProjectId] = useState(ex?.po.project_id || (openProjects.some((p) => p.id === presetProject) ? presetProject : ""));
  const [vendorId, setVendorId] = useState(ex?.po.vendor_id || "");
  const [deptId, setDeptId] = useState(ex?.po.department_id || "");
  const [h, setH] = useState({
    description: ex?.rev.description || "", po_date: ex?.rev.po_date || today(), required_date: ex?.rev.required_date || "",
    requested_by: ex?.po.requested_by || me, payment_terms: ex?.rev.payment_terms || "", ship_to: ex?.rev.ship_to || "",
    delivery_instructions: ex?.rev.delivery_instructions || "", vendor_contact_name: ex?.rev.vendor_contact_name || "",
    vendor_phone: ex?.rev.vendor_phone || "", vendor_email: ex?.rev.vendor_email || "", request_reason: ex?.rev.request_reason || "",
    change_reason: ex?.rev.change_reason || "", freight: ex ? num(ex.rev.freight) : "", freight_cost_code_id: ex?.rev.freight_cost_code_id || "",
    additional_charges: ex ? num(ex.rev.additional_charges) : "", additional_charges_note: ex?.rev.additional_charges_note || "",
    additional_cost_code_id: ex?.rev.additional_cost_code_id || "",
  });
  const blank = (): LineForm => ({ key: newKey(), line_key: "", item_code: "", description: "", quantity: "1", unit: "EA", unit_price: "", discount_percent: "", tax_percent: data.defaultTax === "0" ? "" : data.defaultTax, cost_code_id: "" });
  const [lines, setLines] = useState<LineForm[]>(ex ? ex.lines.map((l) => ({
    key: l.id, line_key: l.line_key, item_code: l.item_code || "", description: l.description, quantity: num(l.quantity), unit: l.unit,
    unit_price: num(l.unit_price), discount_percent: num(l.discount_percent) === "0" ? "" : num(l.discount_percent),
    tax_percent: num(l.tax_percent) === "0" ? "" : num(l.tax_percent), cost_code_id: l.cost_code_id })) : [blank()]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    if (!dirty) return;
    const f = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener("beforeunload", f);
    return () => window.removeEventListener("beforeunload", f);
  }, [dirty]);

  const setHf = (k: keyof typeof h) => (e: { target: { value: string } }) => { setH({ ...h, [k]: e.target.value }); setDirty(true); };
  const setLine = (i: number, k: keyof LineForm, v: string) => { setLines(lines.map((l, j) => (j === i ? { ...l, [k]: v } : l))); setDirty(true); };

  const pickVendor = (vid: string) => {
    setVendorId(vid); setDirty(true);
    const v = data.vendors.find((x) => x.id === vid);
    if (v) setH((cur) => ({ ...cur, vendor_contact_name: v.contact_name || "", vendor_phone: v.phone || "", vendor_email: v.email || "", payment_terms: v.payment_terms || "" }));
  };
  const pickProject = (pid: string) => {
    setProjectId(pid); setDirty(true);
    const p = data.projects.find((x) => x.id === pid);
    if (p && !h.ship_to) setH((cur) => ({ ...cur, ship_to: [p.name, p.location].filter(Boolean).join("\n") }));
  };

  const calc = useMemo(() => lines.map((l) => calcLine(l.quantity, l.unit_price, l.discount_percent, l.tax_percent)), [lines]);
  const totals = useMemo(() => {
    let g = 0n, d = 0n, t = 0n;
    for (const c of calc) if (c) { g += c.gross; d += c.discount; t += c.tax; }
    const fr = toCents(h.freight) ?? 0n, ad = toCents(h.additional_charges) ?? 0n;
    return { g, d, t, fr, ad, total: g - d + t + fr + ad };
  }, [calc, h.freight, h.additional_charges]);

  const check = (): string | null => {
    if (!projectId) return "Choose a project.";
    if (!vendorId) return "Choose a vendor.";
    if (h.description.trim().length < 2) return "Add a short description.";
    if (isRevision && !h.change_reason.trim()) return "Give the reason for this revision.";
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (!l.description.trim()) return `Line ${i + 1} needs a description.`;
      if (!l.cost_code_id) return `Line ${i + 1} needs a cost code.`;
      const got = ex?.received[l.line_key] || 0;
      if (got > 0 && Number(l.quantity.replace(/,/g, "")) < got) return `Line ${i + 1} can't be less than the ${got} already received.`;
      if (!calc[i]) return `Line ${i + 1}: check quantity (more than 0), unit price, and percentages (0 to 100, up to 4 decimals).`;
    }
    if (toCents(h.freight) === null || toCents(h.additional_charges) === null) return "Freight and additional charges must be dollar amounts.";
    if (totals.fr > 0n && !h.freight_cost_code_id) return "Choose a cost code for freight.";
    if (totals.ad > 0n && !h.additional_cost_code_id) return "Choose a cost code for additional charges.";
    return null;
  };

  const payload = () => ({
    header: { ...h, freight: h.freight.trim() || "0", additional_charges: h.additional_charges.trim() || "0" },
    lines: lines.map((l) => ({ line_key: l.line_key || null, item_code: l.item_code, description: l.description, quantity: l.quantity.replace(/,/g, ""),
      unit: l.unit, unit_price: l.unit_price.replace(/,/g, ""), discount_percent: l.discount_percent || "0",
      tax_percent: l.tax_percent || "0", cost_code_id: l.cost_code_id })),
  });

  const save = async (submit: boolean) => {
    const bad = check();
    if (bad) { setErr(bad); return; }
    setBusy(true); setErr("");
    const { header, lines: pl } = payload();
    let poId: string | undefined;
    let saved = false;
    try {
      if (!ex) {
        const r = await rpc<{ id: string; po_number: string }>("create_po", { p_client_key: clientKey.current, p_project: projectId,
          p_vendor: vendorId, p_department: deptId || null, p_header: header, p_lines: pl });
        poId = r.id;
        setDirty(false);
        if (submit) await rpc("submit_po", { p_po: r.id });
        toast(submit ? `${r.po_number} submitted for approval` : `${r.po_number} saved as draft`);
      } else {
        version.current = await rpc<number>("save_po_draft", { p_po: ex.po.id, p_version: version.current, p_vendor: isRevision ? null : vendorId,
          p_department: deptId || null, p_header: header, p_lines: pl });
        saved = true;
        setDirty(false);
        if (submit) await rpc("submit_po", { p_po: ex.po.id });
        toast(submit ? "Submitted for approval" : "Saved");
      }
      nav(`/purchase-orders/${poId || ex!.po.id}`);
    } catch (e) {
      if (poId && !ex) {
        // The draft exists; only the submit failed. Show it on the PO page.
        toast(`Saved as draft, but not submitted: ${errText(e)}`, true);
        nav(`/purchase-orders/${poId}`);
      } else if (ex && submit && saved) {
        toast(`Saved, but not submitted: ${errText(e)}`, true);
        nav(`/purchase-orders/${ex.po.id}`);
      } else setErr(errText(e));
    } finally { setBusy(false); }
  };

  const vendor = data.vendors.find((v) => v.id === vendorId);
  const codeSel = (value: string, on: (v: string) => void, label: string) => (
    <select className="sel" style={{ width: "100%" }} aria-label={label} value={value} onChange={(e) => on(e.target.value)}>
      <option value="">Cost code</option>{activeCodes.map((c) => <option key={c.id} value={c.id}>{c.code} {c.name}</option>)}
    </select>);

  return (
    <>
      <div className="ph">
        <div><h1>{ex ? `${ex.po.po_number} · ${revLabel(ex.rev.revision_no)}` : "New purchase order"}</h1>
          <p>{ex ? "Changes save to the open draft. The database recalculates every total on save." : "The PO number is assigned when you first save. Numbers are never reused."}</p></div>
        <div className="acts">
          <Link className="btn ghost" to={ex ? `/purchase-orders/${ex.po.id}` : "/purchase-orders"}>Cancel</Link>
        </div>
      </div>
      <div className="grid g-7-5">
        <div>
          <section className="card fs">
            <div className="card-h"><h3><span className="n">1</span>Project and vendor</h3></div>
            <div className="card-b fg">
              <Field label="Project" req><select className="sel" style={{ width: "100%" }} value={projectId} disabled={Boolean(ex)} onChange={(e) => pickProject(e.target.value)}>
                <option value="">Choose a project</option>{openProjects.map((p) => <option key={p.id} value={p.id}>{p.job_number} · {p.name}</option>)}</select></Field>
              <Field label="Vendor" req hint={isRevision ? "The vendor can't change on a revision." : vendor ? `${vendor.vendor_code} · ${vendor.payment_terms}` : undefined}>
                <select className="sel" style={{ width: "100%" }} value={vendorId} disabled={isRevision} onChange={(e) => pickVendor(e.target.value)}>
                  <option value="">Choose a vendor</option>{activeVendors.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</select></Field>
              <Field label="Requested by"><select className="sel" style={{ width: "100%" }} value={h.requested_by} disabled={isRevision} onChange={setHf("requested_by")}>
                {people.map((p) => <option key={p.id} value={p.id}>{personName(p)}</option>)}</select></Field>
              <Field label="Description" req className="span2"><input className="inp" value={h.description} maxLength={300} onChange={setHf("description")} placeholder="What is being bought" /></Field>
              {data.depts.length > 0 ? <Field label="Department"><select className="sel" style={{ width: "100%" }} value={deptId} disabled={isRevision} onChange={(e) => { setDeptId(e.target.value); setDirty(true); }}>
                <option value="">None</option>{data.depts.filter((d) => d.is_active).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></Field> : <div />}
              <Field label="PO date"><input className="inp" type="date" value={h.po_date} onChange={setHf("po_date")} /></Field>
              <Field label="Required by"><input className="inp" type="date" value={h.required_date} onChange={setHf("required_date")} /></Field>
              <Field label="Payment terms"><input className="inp" value={h.payment_terms} maxLength={40} onChange={setHf("payment_terms")} /></Field>
              {isRevision && <Field label="Reason for this revision" req className="span2" hint="Shown to approvers next to the change in total.">
                <textarea className="inp" value={h.change_reason} maxLength={2000} onChange={setHf("change_reason")} /></Field>}
            </div>
          </section>

          <section className="card fs">
            <div className="card-h"><h3><span className="n">2</span>Line items</h3>
              <div className="acts"><button className="btn sm" onClick={() => { setLines([...lines, blank()]); setDirty(true); }}><Icon n="plus" />Add line</button></div></div>
            {lines.map((l, i) => {
              const c = calc[i];
              return (
                <div className="li" key={l.key}>
                  <div className="li-n">{i + 1}</div>
                  <div className="li-g">
                    <div className="li-a">
                      <Field label="Item code"><input className="inp" value={l.item_code} maxLength={60} onChange={(e) => setLine(i, "item_code", e.target.value)} /></Field>
                      <Field label="Description" req><input className="inp" value={l.description} maxLength={500} onChange={(e) => setLine(i, "description", e.target.value)} /></Field>
                      <Field label="Cost code" req>{codeSel(l.cost_code_id, (v) => setLine(i, "cost_code_id", v), `Line ${i + 1} cost code`)}</Field>
                    </div>
                    <div className="li-b">
                      <Field label="Qty" hint={ex?.received[l.line_key] ? `${ex.received[l.line_key]} received` : undefined}><input className="inp r num" inputMode="decimal" value={l.quantity} onChange={(e) => setLine(i, "quantity", e.target.value)} /></Field>
                      <Field label="Unit"><input className="inp" value={l.unit} maxLength={12} onChange={(e) => setLine(i, "unit", e.target.value.toUpperCase())} /></Field>
                      <Field label="Unit price"><input className="inp r num" inputMode="decimal" value={l.unit_price} placeholder="0.00" onChange={(e) => setLine(i, "unit_price", e.target.value)} /></Field>
                      <Field label="Disc %"><input className="inp r num" inputMode="decimal" value={l.discount_percent} placeholder="0" onChange={(e) => setLine(i, "discount_percent", e.target.value)} /></Field>
                      <Field label="Tax %"><input className="inp r num" inputMode="decimal" value={l.tax_percent} placeholder="0" onChange={(e) => setLine(i, "tax_percent", e.target.value)} /></Field>
                      <div className="f li-tot"><label className="r" style={{ textAlign: "right" }}>Line total</label><div className="lt num">{c ? fmtCents(c.total) : <span className="faint">-</span>}</div></div>
                    </div>
                  </div>
                  <button className="iconbtn" aria-label={`Remove line ${i + 1}`} title={ex?.received[l.line_key] ? "Goods have been received on this line" : undefined} disabled={lines.length === 1 || Boolean(ex?.received[l.line_key])} onClick={() => { setLines(lines.filter((_, j) => j !== i)); setDirty(true); }}><Icon n="trash" /></button>
                </div>);
            })}
          </section>

          <section className="card fs">
            <div className="card-h"><h3><span className="n">3</span>Charges and delivery</h3></div>
            <div className="card-b fg">
              <Field label="Freight" hint="Not taxed."><input className="inp r num" inputMode="decimal" value={h.freight} placeholder="0.00" onChange={setHf("freight")} /></Field>
              <Field label="Freight cost code">{codeSel(h.freight_cost_code_id, (v) => { setH({ ...h, freight_cost_code_id: v }); setDirty(true); }, "Freight cost code")}</Field>
              <div />
              <Field label="Additional charges"><input className="inp r num" inputMode="decimal" value={h.additional_charges} placeholder="0.00" onChange={setHf("additional_charges")} /></Field>
              <Field label="Additional charges cost code">{codeSel(h.additional_cost_code_id, (v) => { setH({ ...h, additional_cost_code_id: v }); setDirty(true); }, "Additional charges cost code")}</Field>
              <Field label="What the charge is for"><input className="inp" value={h.additional_charges_note} maxLength={200} onChange={setHf("additional_charges_note")} /></Field>
              <Field label="Vendor contact"><input className="inp" value={h.vendor_contact_name} maxLength={120} onChange={setHf("vendor_contact_name")} /></Field>
              <Field label="Vendor phone"><input className="inp" value={h.vendor_phone} maxLength={40} onChange={setHf("vendor_phone")} /></Field>
              <Field label="Vendor email"><input className="inp" type="email" value={h.vendor_email} maxLength={200} onChange={setHf("vendor_email")} /></Field>
              <Field label="Ship to" className="span2"><textarea className="inp" value={h.ship_to} maxLength={500} onChange={setHf("ship_to")} /></Field>
              <Field label="Delivery instructions"><textarea className="inp" value={h.delivery_instructions} maxLength={1000} onChange={setHf("delivery_instructions")} /></Field>
              <Field label="Why it's needed" className="span2"><textarea className="inp" value={h.request_reason} maxLength={2000} onChange={setHf("request_reason")} /></Field>
            </div>
          </section>
        </div>
        <div>
          <div className="card card-b sum">
            <h3 style={{ margin: "0 0 10px", fontSize: 14 }}>Summary</h3>
            <div className="row"><span>Subtotal</span><span className="num">{fmtCents(totals.g)}</span></div>
            {totals.d > 0n && <div className="row"><span>Discounts</span><span className="num">-{fmtCents(totals.d)}</span></div>}
            <div className="row"><span>Tax</span><span className="num">{fmtCents(totals.t)}</span></div>
            <div className="row"><span>Freight</span><span className="num">{fmtCents(totals.fr)}</span></div>
            {totals.ad > 0n && <div className="row"><span>Additional</span><span className="num">{fmtCents(totals.ad)}</span></div>}
            <div className="row tot"><span>Total</span><span className="num">{fmtCents(totals.total)}</span></div>
            {err && <div className="err" role="alert" style={{ marginTop: 12 }}>{err}</div>}
            <div className="stack" style={{ marginTop: 14 }}>
              <button className="btn pri" style={{ justifyContent: "center" }} disabled={busy} onClick={() => save(true)}>{busy ? "Saving" : "Save and submit"}</button>
              <button className="btn" style={{ justifyContent: "center" }} disabled={busy} onClick={() => save(false)}>Save draft</button>
            </div>
            <div className="callout blue">Drafts are not commitments. Only the approved amount counts against the job.</div>
          </div>
        </div>
      </div>
    </>
  );
}
