import { useRef, useState } from "react";
import { Badge, Empty, Field, Icon, Modal, useToast } from "./ui";
import { useAuth } from "../lib/auth";
import { db, q, useLoad, type Profile } from "../lib/data";
import { fdate, personName, today } from "../lib/format";
import { docsFn, errText, rpc, supabase } from "../lib/supabase";

export type EntityType = "purchase_order" | "goods_receipt" | "vendor_invoice" | "payment" | "vendor" | "work_order";
export type Category = "quote" | "po_pdf" | "delivery_slip" | "photo" | "invoice_scan" | "payment_proof" | "w9" | "insurance" | "license" | "other" | "work_order_pdf" | "signing_document";
export type Doc = { id: string; entity_type: EntityType; entity_id: string; project_id: string | null; po_id: string | null;
  vendor_id: string | null; category: Category; title: string | null; file_name: string; mime_type: string; size_bytes: number;
  storage_path: string; po_revision_no: number | null; expires_on: string | null; status: string; uploaded_by: string | null;
  created_at: string };
export type Target = { entity_type: EntityType; entity_id: string; label: string };

export const CATEGORY: Record<Category, string> = {
  quote: "Vendor quote", po_pdf: "PO PDF", delivery_slip: "Delivery slip", photo: "Photo", invoice_scan: "Invoice scan",
  payment_proof: "Proof of payment", w9: "W-9", insurance: "Insurance certificate", license: "License", other: "Other",
  work_order_pdf: "Signed work order", signing_document: "Document to sign",
};
// Same table as document_rule in the database, which is what actually decides.
export const RULES: Record<EntityType, { perm: string; cats: Category[] }> = {
  purchase_order: { perm: "po.create", cats: ["quote", "photo", "other"] },
  goods_receipt: { perm: "grn.create", cats: ["delivery_slip", "photo", "other"] },
  vendor_invoice: { perm: "invoice.record", cats: ["invoice_scan", "other"] },
  payment: { perm: "payment.record", cats: ["payment_proof", "other"] },
  vendor: { perm: "vendor.manage", cats: ["w9", "insurance", "license", "other"] },
  work_order: { perm: "wo.create", cats: ["quote", "photo", "other", "signing_document"] },
};
const EXPIRES: Category[] = ["insurance", "license", "w9"];
const MAX_MB = 15;

export const fsize = (n: number) => n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;

/** Open a stored file in a new tab through a short-lived signed link. */
export async function openDoc(path: string) {
  const w = window.open("", "_blank"); // opened now, so the popup blocker allows it
  try {
    const { data, error } = await supabase.storage.from("procurement-docs").createSignedUrl(path, 300);
    if (error || !data) throw new Error(error?.message || "The file can't be opened");
    if (w) { w.opener = null; w.location.href = data.signedUrl; } else window.location.href = data.signedUrl;
  } catch (e) { w?.close(); throw e; }
}

/** Get the stored PDF for a PO revision, making it the first time, and open it. */
export async function openPoPdf(poId: string, revisionNo?: number) {
  const w = window.open("", "_blank");
  try {
    const r = await docsFn<{ path: string }>({ action: "po_pdf", po_id: poId, ...(revisionNo != null ? { revision_no: revisionNo } : {}) });
    const { data, error } = await supabase.storage.from("procurement-docs").createSignedUrl(r.path, 300);
    if (error || !data) throw new Error(error?.message || "The PDF can't be opened");
    if (w) { w.opener = null; w.location.href = data.signedUrl; } else window.location.href = data.signedUrl;
  } catch (e) { w?.close(); throw e; }
}

/**
 * Documents for one record, or for a PO and everything filed under it.
 * targets: the records a file can be attached to here. Only those the user may add to are offered.
 * labels: names for records the documents belong to, by id.
 */
export function DocumentsCard({ filter, targets, labels, people, reloadKey, title = "Documents", note, onChanged }: {
  filter: { po_id: string } | { entity_type: EntityType; entity_id: string }; targets: Target[]; labels: Record<string, string>;
  people: Record<string, Profile>; reloadKey?: unknown; title?: string; note?: string; onChanged?: () => void;
}) {
  const { can, access } = useAuth();
  const toast = useToast();
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<Doc | null>(null);
  const [err, setErr] = useState("");
  const { data, reload } = useLoad(() => {
    let x = db.from("documents").select("*");
    x = "po_id" in filter ? x.eq("po_id", filter.po_id) : x.eq("entity_type", filter.entity_type).eq("entity_id", filter.entity_id);
    return q<Doc[]>(x.order("created_at", { ascending: false }));
  }, [JSON.stringify(filter), reloadKey]);
  const docs = data || [];
  const allowed = targets.filter((t) => can(RULES[t.entity_type].perm));
  const canRemove = (d: Doc) => d.category !== "po_pdf" && d.category !== "work_order_pdf" && (d.uploaded_by === access?.user_id || can(RULES[d.entity_type].perm));
  const open = async (d: Doc) => { setErr(""); try { await openDoc(d.storage_path); } catch (e) { setErr(errText(e)); } };
  const expired = (d: Doc) => d.expires_on && d.expires_on < today();

  return (
    <div className="card">
      <div className="card-h"><h2>{title}</h2>
        {allowed.length > 0 && <div className="acts"><button className="btn sm" onClick={() => setAdding(true)}><Icon n="plus" />Attach file</button></div>}</div>
      {docs.length === 0 ? <Empty>No documents yet.</Empty> : (
        <ul className="list">{docs.map((d) => (
          <li key={d.id}>
            <span className="docic" aria-hidden="true">{d.mime_type === "application/pdf" ? "PDF" : "IMG"}</span>
            <div className="m" style={{ minWidth: 0 }}>
              <div className="t1"><a href="#" className="idlink" onClick={(e) => { e.preventDefault(); open(d); }}>{d.title || d.file_name}</a></div>
              <div className="t2">{CATEGORY[d.category]}{labels[d.entity_id] && <> · {labels[d.entity_id]}</>} · {fsize(d.size_bytes)} ·{" "}
                {d.category === "po_pdf" || d.category === "work_order_pdf" ? "made" : "added"} {fdate(d.created_at)}{d.uploaded_by && people[d.uploaded_by] && <> by {personName(people[d.uploaded_by])}</>}
                {d.expires_on && <> · expires {fdate(d.expires_on)}</>}</div>
            </div>
            {expired(d) && <Badge s="rejected" text="Expired" />}
            {canRemove(d) && <button className="btn sm ghost" onClick={() => setRemoving(d)}>Remove</button>}
          </li>))}</ul>)}
      {(note || err) && <div style={{ padding: "0 16px 14px" }}>
        {note && <p className="faint" style={{ fontSize: 12.5, margin: "10px 0 0" }}>{note}</p>}
        {err && <div className="err" role="alert" style={{ marginTop: 10 }}>{err}</div>}</div>}
      {adding && <AttachModal targets={allowed} onClose={() => setAdding(false)} onDone={(n) => { setAdding(false); toast(`${n} attached`); reload(); onChanged?.(); }} />}
      {removing && <RemoveModal doc={removing} onClose={() => setRemoving(null)} onDone={() => { setRemoving(null); toast("Document removed"); reload(); onChanged?.(); }} />}
    </div>
  );
}

export function AttachModal({ targets, onClose, onDone, only }: { targets: Target[]; onClose: () => void; onDone: (name: string) => void; only?: Category }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [ti, setTi] = useState(0);
  const t = targets[ti];
  const [cat, setCat] = useState<Category>(only || RULES[t.entity_type].cats[0]);
  const pdfOnly = cat === "signing_document";
  const [titleText, setTitle] = useState("");
  const [expires, setExpires] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const pick = (i: number) => { setTi(i); setCat(RULES[targets[i].entity_type].cats[0]); };
  const save = async () => {
    if (!file) { setErr("Choose a file."); return; }
    if (pdfOnly && file.type !== "application/pdf" && !/\.pdf$/i.test(file.name)) { setErr("The document to sign must be a PDF."); return; }
    if (file.size > MAX_MB * 1024 * 1024) { setErr(`Files can be up to ${MAX_MB} MB.`); return; }
    setBusy(true); setErr("");
    try {
      const f = new FormData();
      f.set("file", file); f.set("entity_type", t.entity_type); f.set("entity_id", t.entity_id); f.set("category", cat);
      if (titleText.trim()) f.set("title", titleText.trim());
      if (expires && EXPIRES.includes(cat)) f.set("expires_on", expires);
      await docsFn(f);
      onDone(titleText.trim() || file.name);
    } catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  };
  return (
    <Modal title={only === "signing_document" ? "Upload the document to sign" : "Attach file"} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn pri" disabled={busy || !file} onClick={save}>{busy ? "Uploading" : "Attach"}</button></>}>
      <Field label="File" req>
        <input ref={fileRef} className="inp" type="file" accept={pdfOnly ? "application/pdf,.pdf" : "application/pdf,image/png,image/jpeg,image/webp,.pdf,.png,.jpg,.jpeg,.webp"}
          aria-label="File" onChange={(e) => { setFile(e.target.files?.[0] || null); setErr(""); }} />
      </Field>
      <p className="faint" style={{ fontSize: 12.5, margin: "4px 0 12px" }}>{pdfOnly
        ? `A PDF, up to ${MAX_MB} MB. It goes to the subcontractor with the signing email, and the signed copy is these pages with their signature added.`
        : `PDF, PNG, JPEG or WebP, up to ${MAX_MB} MB. Files are kept for good. Removing one hides it.`}</p>
      {targets.length > 1 && <Field label="Attach to" req><select className="sel" style={{ width: "100%" }} value={ti} onChange={(e) => pick(Number(e.target.value))}>
        {targets.map((x, i) => <option key={x.entity_id} value={i}>{x.label}</option>)}</select></Field>}
      <div className="fg" style={{ gridTemplateColumns: "repeat(2,minmax(0,1fr))", marginTop: 12 }}>
        <Field label="Kind" req><select className="sel" style={{ width: "100%" }} value={cat} disabled={Boolean(only)} onChange={(e) => setCat(e.target.value as Category)}>
          {RULES[t.entity_type].cats.map((c) => <option key={c} value={c}>{CATEGORY[c]}</option>)}</select></Field>
        {EXPIRES.includes(cat) ? <Field label="Expires on"><input className="inp" type="date" value={expires} onChange={(e) => setExpires(e.target.value)} /></Field> : <span />}
        <Field label="Title" className="span2"><input className="inp" maxLength={200} placeholder={file?.name || "Optional"} value={titleText} onChange={(e) => setTitle(e.target.value)} /></Field>
      </div>
      {err && <div className="err" role="alert" style={{ marginTop: 12 }}>{err}</div>}
    </Modal>
  );
}

function RemoveModal({ doc, onClose, onDone }: { doc: Doc; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const run = async () => {
    setBusy(true); setErr("");
    try { await rpc("remove_document", { p_id: doc.id, p_reason: reason.trim() }); onDone(); }
    catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  };
  return (
    <Modal title={`Remove ${doc.title || doc.file_name}`} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn danger" disabled={busy || reason.trim().length < 2} onClick={run}>{busy ? "Removing" : "Remove"}</button></>}>
      <p style={{ marginTop: 0 }}>It disappears from this list. The file itself is kept, and the removal is recorded with your reason.</p>
      <Field label="Reason" req><input className="inp" maxLength={2000} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      {err && <div className="err" role="alert" style={{ marginTop: 12 }}>{err}</div>}
    </Modal>
  );
}
