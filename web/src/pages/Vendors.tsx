import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { Shell } from "../components/Shell";
import { DocumentsCard } from "../components/Documents";
import { POTable } from "../components/POTable";
import { Badge, Empty, ErrorBox, Field, Icon, Loading, Modal, PageLoading, Stat, useToast } from "../components/ui";
import { useAuth } from "../lib/auth";
import { db, loadPeople, q, useLoad, type Compliance, type PoSummary, type Vendor, type VendorSummary, type WorkOrderSummary } from "../lib/data";
import { ComplianceCard, WOTable } from "./WorkOrders";
import { fdate } from "../lib/format";
import { money } from "../lib/money";
import { errText, rpc } from "../lib/supabase";

type TaxInfo = { vendor_id: string; tax_id: string | null; w9_received_on: string | null; insurance_expires_on: string | null };

export function VendorsPage() {
  const { can } = useAuth();
  const [text, setText] = useState("");
  const [showInactive, setShowInactive] = useState(false);
  const [subsOnly, setSubsOnly] = useState(false);
  const [adding, setAdding] = useState(false);
  const { data, error, loading, reload } = useLoad(() => q<VendorSummary[]>(db.from("vendor_summary").select("*").order("name")), []);
  const t = text.trim().toLowerCase();
  const rows = (data || []).filter((v) => (showInactive || v.is_active) && (!subsOnly || v.is_subcontractor)
    && (!t || [v.name, v.vendor_code, v.category, v.contact_name, v.trade].some((x) => (x || "").toLowerCase().includes(t))));
  return (
    <Shell crumbs={[["Vendors"]]}>
      <div className="ph">
        <div><h1>Vendors</h1><p>Totals cover the projects you can see.</p></div>
        {can("vendor.manage") && <div className="acts"><button className="btn pri" onClick={() => setAdding(true)}><Icon n="plus" />New vendor</button></div>}
      </div>
      <div className="card">
        <div className="toolbar">
          <div className="search2"><Icon n="search" /><input placeholder="Name, code, category, contact" aria-label="Filter vendors" value={text} onChange={(e) => setText(e.target.value)} /></div>
          <label className="check"><input type="checkbox" checked={subsOnly} onChange={(e) => setSubsOnly(e.target.checked)} /> Subcontractors only</label>
          <label className="check"><input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} /> Show inactive</label>
        </div>
        {loading && !data ? <Loading /> : error ? <div className="card-b"><ErrorBox msg={error} retry={reload} /></div> : rows.length === 0 ? <Empty>No vendors found.</Empty> : (
          <div className="tw"><table className="t cards">
            <thead><tr><th>Code</th><th>Vendor</th><th>Category</th><th>Contact</th><th>Terms</th><th className="r">POs</th><th className="r">Committed</th></tr></thead>
            <tbody>{rows.map((v) => (
              <tr key={v.id}>
                <td data-l="Code"><Link className="idlink" to={`/vendors/${v.id}`}>{v.vendor_code}</Link></td>
                <td data-l="Vendor" className="desc"><span className="mono-av" aria-hidden="true">{initials(v.name)}</span>{v.name} {v.is_subcontractor && <Badge s="sent" text="Subcontractor" />} {!v.is_active && <Badge s="voided" text="Inactive" />}</td>
                <td data-l="Category">{v.category}{v.trade && <div className="faint" style={{ fontSize: 12 }}>{v.trade}</div>}</td>
                <td data-l="Contact">{v.contact_name}{v.phone && <div className="faint" style={{ fontSize: 12 }}>{v.phone}</div>}</td>
                <td data-l="Terms">{v.payment_terms}</td>
                <td data-l="POs" className="r num">{v.po_count}</td>
                <td data-l="Committed" className="r num">{money(v.committed_amount, false)}</td>
              </tr>))}</tbody>
          </table></div>)}
      </div>
      {adding && <VendorForm vendor={null} onClose={() => setAdding(false)} onSaved={() => { setAdding(false); reload(); }} />}
    </Shell>
  );
}

function VendorForm({ vendor, onClose, onSaved }: { vendor: Vendor | null; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [f, setF] = useState({
    name: vendor?.name || "", category: vendor?.category || "", contact_name: vendor?.contact_name || "", phone: vendor?.phone || "",
    email: vendor?.email || "", billing_address: vendor?.billing_address || "", payment_terms: vendor?.payment_terms || "Net 30",
    notes: vendor?.notes || "", is_active: vendor?.is_active ?? true,
  });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const save = async () => {
    setBusy(true); setErr("");
    try {
      await rpc("save_vendor", { p_id: vendor?.id || null, p_name: f.name.trim(), p_category: f.category.trim() || null,
        p_contact_name: f.contact_name.trim() || null, p_phone: f.phone.trim() || null, p_email: f.email.trim() || null,
        p_billing_address: f.billing_address.trim() || null, p_payment_terms: f.payment_terms.trim() || "Net 30",
        p_is_active: f.is_active, p_notes: f.notes.trim() || null });
      toast(vendor ? "Vendor saved" : "Vendor added");
      onSaved();
    } catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  };
  return (
    <Modal title={vendor ? `Edit ${vendor.name}` : "New vendor"} onClose={onClose} wide
      footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn pri" disabled={busy} onClick={save}>{busy ? "Saving" : "Save vendor"}</button></>}>
      <div className="fg" style={{ gridTemplateColumns: "repeat(2,minmax(0,1fr))" }}>
        <Field label="Vendor name" req className="span2"><input className="inp" value={f.name} maxLength={160} onChange={set("name")} /></Field>
        <Field label="Category"><input className="inp" value={f.category} maxLength={80} onChange={set("category")} placeholder="Equipment, rebar, tile" /></Field>
        <Field label="Payment terms"><input className="inp" value={f.payment_terms} maxLength={40} onChange={set("payment_terms")} /></Field>
        <Field label="Contact"><input className="inp" value={f.contact_name} maxLength={120} onChange={set("contact_name")} /></Field>
        <Field label="Phone"><input className="inp" value={f.phone} maxLength={40} onChange={set("phone")} /></Field>
        <Field label="Email" className="span2"><input className="inp" type="email" value={f.email} maxLength={200} onChange={set("email")} /></Field>
        <Field label="Billing address" className="span2"><textarea className="inp" value={f.billing_address} maxLength={500} onChange={set("billing_address")} /></Field>
        <Field label="Notes" className="span2"><textarea className="inp" value={f.notes} maxLength={2000} onChange={set("notes")} /></Field>
        {vendor && <label className="check"><input type="checkbox" checked={f.is_active} onChange={(e) => setF({ ...f, is_active: e.target.checked })} /> Active (inactive vendors can't get new POs)</label>}
      </div>
      {err && <div className="err" role="alert" style={{ marginTop: 14 }}>{err}</div>}
    </Modal>
  );
}

function TaxForm({ vendor, tax, onClose, onSaved }: { vendor: Vendor; tax: TaxInfo | null; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [f, setF] = useState({ tax_id: tax?.tax_id || "", w9: tax?.w9_received_on || "", ins: tax?.insurance_expires_on || "" });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const save = async () => {
    setBusy(true); setErr("");
    try {
      await rpc("save_vendor_tax_info", { p_vendor: vendor.id, p_tax_id: f.tax_id.trim() || null, p_w9_received_on: f.w9 || null, p_insurance_expires_on: f.ins || null });
      toast("Tax details saved"); onSaved();
    } catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  };
  return (
    <Modal title={`Tax and insurance for ${vendor.name}`} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn pri" disabled={busy} onClick={save}>{busy ? "Saving" : "Save"}</button></>}>
      <div className="stack">
        <Field label="Tax ID (EIN or SSN)" hint="Only people who manage vendors can see this."><input className="inp" value={f.tax_id} maxLength={20} onChange={(e) => setF({ ...f, tax_id: e.target.value })} autoComplete="off" /></Field>
        <Field label="W-9 received"><input className="inp" type="date" value={f.w9} onChange={(e) => setF({ ...f, w9: e.target.value })} /></Field>
        <Field label="Insurance expires"><input className="inp" type="date" value={f.ins} onChange={(e) => setF({ ...f, ins: e.target.value })} /></Field>
      </div>
      {err && <div className="err" role="alert" style={{ marginTop: 14 }}>{err}</div>}
    </Modal>
  );
}

export function VendorPage() {
  const { id = "" } = useParams();
  const { can } = useAuth();
  const [editing, setEditing] = useState<"vendor" | "tax" | "sub" | null>(null);
  const manage = can("vendor.manage");
  const { data, error, loading, reload } = useLoad(async () => {
    const [vendor, sum, pos, tax, people, wos, comp] = await Promise.all([
      q<Vendor>(db.from("vendors").select("*").eq("id", id).single()),
      q<VendorSummary>(db.from("vendor_summary").select("*").eq("id", id).single()),
      q<PoSummary[]>(db.from("po_summary").select("*").eq("vendor_id", id).order("created_at", { ascending: false })),
      manage ? q<TaxInfo[]>(db.from("vendor_tax_info").select("*").eq("vendor_id", id)) : Promise.resolve([] as TaxInfo[]),
      loadPeople(),
      q<WorkOrderSummary[]>(db.from("work_order_summary").select("*").eq("vendor_id", id).order("created_at", { ascending: false })),
      rpc<Compliance>("vendor_compliance", { p_vendor: id }),
    ]);
    return { vendor, sum, pos, tax: tax[0] || null, people, wos, comp };
  }, [id, manage]);

  if (loading && !data) return <Shell crumbs={[["Vendors", "/vendors"], ["Loading"]]}><PageLoading /></Shell>;
  if (error || !data) return <Shell crumbs={[["Vendors", "/vendors"], ["Not found"]]}><ErrorBox msg={error || "Vendor not found."} /></Shell>;
  const { vendor: v, sum, pos, tax } = data;
  const insExpired = tax?.insurance_expires_on && tax.insurance_expires_on < new Date().toISOString().slice(0, 10);
  return (
    <Shell crumbs={[["Vendors", "/vendors"], [v.name]]}>
      <div className="ph">
        <div className="vhead"><span className="mono-av lg" aria-hidden="true">{initials(v.name)}</span><div><div className="eyebrow num">Vendor {v.vendor_code}</div><h1>{v.name}</h1><p>{v.category || "No category"} {v.is_subcontractor && <Badge s="sent" text={v.trade ? `Subcontractor · ${v.trade}` : "Subcontractor"} />} {!v.is_active && <Badge s="voided" text="Inactive" />}</p></div></div>
        {(manage || (v.is_subcontractor && v.is_active && can("wo.create"))) && <div className="acts">
          {v.is_subcontractor && v.is_active && can("wo.create") && <Link className="btn pri" to={`/work-orders/new?vendor=${v.id}`}><Icon n="plus" />New work order</Link>}
          {manage && <><button className="btn" onClick={() => setEditing("sub")}>Subcontractor</button><button className="btn" onClick={() => setEditing("tax")}>Tax and insurance</button><button className="btn" onClick={() => setEditing("vendor")}>Edit vendor</button></>}</div>}
      </div>
      <div className="card strip strip6 ledger" style={{ marginBottom: 16 }}>
        <Stat l="Committed" v={money(sum.committed_amount, false)} />
        <Stat l="Pending approval" v={money(sum.pending_amount, false)} />
        <Stat l="POs" v={String(sum.po_count)} s={`${sum.project_count} projects`} />
        <Stat l="Payment terms" v={v.payment_terms} />
        <Stat l="W-9" v={manage ? (tax?.w9_received_on ? fdate(tax.w9_received_on) : "Not on file") : "Restricted"} />
        <Stat l="Insurance" v={manage ? (tax?.insurance_expires_on ? fdate(tax.insurance_expires_on) : "Not on file") : "Restricted"} bad={Boolean(insExpired)} s={insExpired ? "Expired" : undefined} />
      </div>
      <div className="grid g-7-5">
        <div className="card"><div className="card-h"><h2>Purchase orders</h2></div><POTable rows={pos} empty="No POs with this vendor on projects you can see." /></div>
        <div className="card"><div className="card-h"><h2>Contact</h2></div><div className="card-b">
          <dl className="kv">
            <dt>Contact</dt><dd>{v.contact_name || "Not set"}</dd>
            <dt>Phone</dt><dd>{v.phone || "Not set"}</dd>
            <dt>Email</dt><dd>{v.email ? <a href={`mailto:${v.email}`}>{v.email}</a> : "Not set"}</dd>
            <dt>Billing address</dt><dd style={{ whiteSpace: "pre-line" }}>{v.billing_address || "Not set"}</dd>
            {v.notes && <><dt>Notes</dt><dd style={{ whiteSpace: "pre-line" }}>{v.notes}</dd></>}
          </dl>
        </div></div>
      </div>
      {(v.is_subcontractor || data.wos.length > 0) && <div className="grid g-7-5" style={{ marginTop: 16 }}>
        <div className="card"><div className="card-h"><h2>Work orders</h2></div><WOTable rows={data.wos} showSub={false} empty="No work orders with this subcontractor on projects you can see." /></div>
        <ComplianceCard vendor={v} comp={data.comp} link={false} />
      </div>}
      <div style={{ marginTop: 16 }}><DocumentsCard filter={{ entity_type: "vendor", entity_id: v.id }} people={data.people} labels={{}}
        targets={[{ entity_type: "vendor", entity_id: v.id, label: v.name }]}
        note={manage ? "W-9s are visible only to people who manage vendors. Insurance certificates and licenses are visible to everyone." : undefined} /></div>
      {editing === "vendor" && <VendorForm vendor={v} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); reload(); }} />}
      {editing === "sub" && <SubForm vendor={v} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); reload(); }} />}
      {editing === "tax" && <TaxForm vendor={v} tax={tax} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); reload(); }} />}
    </Shell>
  );
}

function SubForm({ vendor, onClose, onSaved }: { vendor: Vendor; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [isSub, setIsSub] = useState(vendor.is_subcontractor);
  const [trade, setTrade] = useState(vendor.trade || "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const save = async () => {
    setBusy(true); setErr("");
    try {
      await rpc("set_vendor_subcontractor", { p_vendor: vendor.id, p_is_sub: isSub, p_trade: trade.trim() || null });
      toast(isSub ? "Marked as a subcontractor" : "No longer a subcontractor"); onSaved();
    } catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  };
  return (
    <Modal title={`${vendor.name} as a subcontractor`} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn pri" disabled={busy} onClick={save}>{busy ? "Saving" : "Save"}</button></>}>
      <p className="muted" style={{ marginTop: 0 }}>Subcontractors can be given work orders. Before one is sent, they need a W-9, an insurance certificate and a license on file, none expired. Add those under Documents with their expiry dates.</p>
      <div className="stack">
        <label className="check"><input type="checkbox" checked={isSub} onChange={(e) => setIsSub(e.target.checked)} /> This vendor is a subcontractor</label>
        <Field label="Trade" hint="For example Plaster, Electrical, Tile"><input className="inp" value={trade} maxLength={80} onChange={(e) => setTrade(e.target.value)} /></Field>
      </div>
      {err && <div className="err" role="alert" style={{ marginTop: 12 }}>{err}</div>}
    </Modal>
  );
}

// Two letters for a vendor's monogram: first letters of the first two words.
function initials(name: string) {
  return name.split(/\s+/).filter((w) => /^[A-Za-z0-9]/.test(w)).slice(0, 2).map((w) => w[0].toUpperCase()).join("");
}
