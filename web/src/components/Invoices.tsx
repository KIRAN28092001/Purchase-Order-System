import { useMemo, useRef, useState } from "react";
import { useAuth } from "../lib/auth";
import type { Profile } from "../lib/data";
import { fdate, fdatetime, personName, today } from "../lib/format";
import { calcLine, centsOf, fmtCents, money, toCents, toUnits } from "../lib/money";
import { errText, rpc } from "../lib/supabase";
import { qty } from "./Receiving";
import { Badge, Field, Modal, useToast } from "./ui";

export type Exception = { code: string; line_no?: number; message: string };
export type Invoice = {
  id: string; po_id: string; project_id: string; vendor_id: string; kind: "invoice" | "credit_note"; seq: number; number: string;
  vendor_ref: string; invoice_date: string; received_on: string; due_date: string; subtotal: number; discount_total: number;
  tax_total: number; freight: number; additional_charges: number; total: number; retainage_percent: number;
  retainage_amount: number; payable_amount: number; notes: string | null; status: "on_hold" | "approved" | "rejected" | "voided";
  exceptions: Exception[]; decided_by: string | null; decided_at: string | null; decision_reason: string | null;
  created_by: string; created_at: string;
};
export type InvoiceLine = { id: string; invoice_id: string; line_key: string; quantity: number; unit_price: number;
  tax_percent: number; line_total: number };
export type Balance = { invoice_id: string; paid_amount: number; retainage_released: number; open_payable: number;
  open_retainage: number; credit_used: number; credit_open: number; payment_state: "unpaid" | "part_paid" | "paid" | null };
/** Paid status of an approved invoice, or how much of a credit note is used. */
export function PaidNote({ i, b }: { i: Invoice; b?: Balance }) {
  if (!b || i.status !== "approved") return null;
  if (i.kind === "credit_note") return Number(b.credit_used) > 0 ? <Badge s="closed" text={Number(b.credit_open) > 0 ? `${money(b.credit_used)} used` : "Used"} /> : null;
  if (b.payment_state === "paid") return <Badge s="received" text="Paid" />;
  if (b.payment_state === "part_paid") return <Badge s="partially_received" text={Number(b.open_payable) > 0 ? `${money(Number(b.paid_amount) + Number(b.retainage_released))} paid` : "Retainage held"} />;
  return null;
}
export type InvoicingLine = { po_id: string; po_line_id: string; line_key: string; line_no: number; description: string; unit: string;
  ordered_qty: number; unit_price: number; discount_percent: number; tax_percent: number; line_total: number;
  received_qty: number; invoiced_qty: number; credited_qty: number; billed_qty: number; billed_amount: number };

const counts = (i: Invoice) => i.status === "on_hold" || i.status === "approved";
const signed = (i: Invoice) => (i.kind === "credit_note" ? -centsOf(i.total) : centsOf(i.total));
export const invoiceBadge = (i: Invoice) => i.status === "on_hold" ? <Badge s="on_hold" />
  : i.status === "approved" ? <Badge s="approved" text={i.kind === "credit_note" ? "Credit applied" : "Approved"} />
  : <Badge s={i.status} />;

type Props = {
  po: { id: string; po_number: string; approved_total: number; freight: number; additional_charges: number; payment_terms: string };
  rows: InvoicingLine[]; invoices: Invoice[]; lines: InvoiceLine[]; balances: Balance[]; people: Record<string, Profile>;
  canInvoice: boolean; canCredit: boolean; canResolve: boolean; onChanged: () => void;
};

export function InvoicesCard({ po, rows, invoices, lines, balances, people, canInvoice, canCredit, canResolve, onChanged }: Props) {
  const { access } = useAuth();
  const [open, setOpen] = useState<"invoice" | "credit_note" | null>(null);
  const [acting, setActing] = useState<{ inv: Invoice; what: "release" | "reject" | "void" } | null>(null);
  if (!canInvoice && invoices.length === 0) return null;
  const byKey = Object.fromEntries(rows.map((r) => [r.line_key, r]));
  const billed = invoices.filter(counts).reduce((a, i) => a + signed(i), 0n);
  const held = invoices.filter((i) => i.status === "on_hold").reduce((a, i) => a + centsOf(i.total), 0n);
  const retain = invoices.filter((i) => counts(i) && i.kind === "invoice").reduce((a, i) => a + centsOf(i.retainage_amount), 0n);

  return (
    <div className="card">
      <div className="card-h"><h3>Invoices</h3>
        <div className="acts">
          {canCredit && <button className="btn sm" onClick={() => setOpen("credit_note")}>Record credit note</button>}
          {canInvoice && <button className="btn sm pri" onClick={() => setOpen("invoice")}>Record invoice</button>}
        </div></div>
      {invoices.length === 0 ? <div className="empty">No invoices yet.</div> : (
        <ul className="list rlist">{invoices.map((i) => {
          const il = lines.filter((l) => l.invoice_id === i.id);
          const mine = i.created_by === access?.user_id;
          return (
            <li key={i.id} style={{ alignItems: "flex-start", opacity: counts(i) ? 1 : 0.65 }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="t1"><span className="num">{i.number}</span> · {i.kind === "credit_note" ? "Credit note" : "Invoice"} {i.vendor_ref} · <b className="num">{i.kind === "credit_note" ? "-" : ""}{money(i.total)}</b></div>
                <div className="t2">Dated {fdate(i.invoice_date)}{i.kind === "invoice" && <> · due {fdate(i.due_date)}</>}
                  {Number(i.retainage_amount) > 0 && <> · {money(i.retainage_amount)} retainage held</>} · {personName(people[i.created_by])}</div>
                <div className="t2">{il.map((l) => `L${byKey[l.line_key]?.line_no ?? "?"} ${qty(l.quantity)} at ${money(l.unit_price)}`).join(", ")}
                  {Number(i.freight) > 0 && `${il.length ? ", " : ""}freight ${money(i.freight)}`}
                  {Number(i.additional_charges) > 0 && `, charges ${money(i.additional_charges)}`}</div>
                {i.exceptions.length > 0 && (
                  <ul className={`exc ${i.status === "on_hold" ? "" : "faint"}`}>{i.exceptions.map((e, n) => <li key={n}>{e.message}</li>)}</ul>)}
                {i.decided_at && <div className="t2">{({ approved: "Released", rejected: "Rejected", voided: "Voided", on_hold: "" })[i.status]} by {personName(people[i.decided_by || ""])}, {fdatetime(i.decided_at)}: {i.decision_reason}</div>}
                {i.notes && <div className="t2" style={{ whiteSpace: "pre-line" }}>{i.notes}</div>}
              </div>
              {invoiceBadge(i)}<PaidNote i={i} b={balances.find((b) => b.invoice_id === i.id)} />
              {i.status === "on_hold" && canResolve && !mine && <button className="btn sm pri" onClick={() => setActing({ inv: i, what: "release" })}>Release</button>}
              {i.status === "on_hold" && (canResolve || canInvoice) && <button className="btn sm" onClick={() => setActing({ inv: i, what: "reject" })}>Reject</button>}
              {counts(i) && canInvoice && !(Number(balances.find((b) => b.invoice_id === i.id)?.paid_amount) || Number(balances.find((b) => b.invoice_id === i.id)?.retainage_released) || Number(balances.find((b) => b.invoice_id === i.id)?.credit_used)) && <button className="btn sm ghost" onClick={() => setActing({ inv: i, what: "void" })}>Void</button>}
            </li>);
        })}</ul>)}
      <div className="card-b faint" style={{ fontSize: 12.5, paddingTop: 10, borderTop: invoices.length ? "1px solid var(--border)" : undefined }}>
        {fmtCents(billed)} invoiced against {money(po.approved_total)} approved{held > 0n && `, ${fmtCents(held)} of it on hold`}{retain > 0n && `, ${fmtCents(retain)} retainage held`}.
        {" "}Invoices are matched to what was received and the PO price. Anything that doesn't match goes on hold.
      </div>
      {open && <RecordModal po={po} kind={open} rows={rows} onClose={() => setOpen(null)} onDone={() => { setOpen(null); onChanged(); }} />}
      {acting && <ActModal inv={acting.inv} what={acting.what} onClose={() => setActing(null)} onDone={() => { setActing(null); onChanged(); }} />}
    </div>
  );
}

function RecordModal({ po, kind, rows, onClose, onDone }: {
  po: Props["po"]; kind: "invoice" | "credit_note"; rows: InvoicingLine[]; onClose: () => void; onDone: () => void;
}) {
  const toast = useToast();
  const key = useRef(crypto.randomUUID());
  const credit = kind === "credit_note";
  const [f, setF] = useState({ ref: "", date: today(), received: today(), due: "", freight: "", charges: "", retainage: "", notes: "" });
  const [ln, setLn] = useState<Record<string, { q: string; p: string; t: string }>>(() =>
    Object.fromEntries(rows.map((r) => [r.line_key, { q: "", p: String(Number(r.unit_price)), t: String(Number(r.tax_percent)) }])));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const setL = (k: string, field: "q" | "p" | "t", v: string) => setLn({ ...ln, [k]: { ...ln[k], [field]: v } });
  const picked = rows.filter((r) => ln[r.line_key].q.trim() !== "");

  // Live preview with the same math and checks as the database. The database result is the record.
  const preview = useMemo(() => {
    let total = 0n; const warn: string[] = []; let bad = "";
    for (const r of picked) {
      const v = ln[r.line_key];
      const c = calcLine(v.q, v.p, String(r.discount_percent), v.t);
      if (!c) { bad ||= `Line ${r.line_no}: check the quantity, price and tax.`; continue; }
      total += c.total;
      const qn = Number(v.q.replace(/,/g, ""));
      if (credit) { if (qn > Number(r.billed_qty)) bad ||= `Line ${r.line_no}: only ${qty(r.billed_qty)} has been billed.`; continue; }
      if (Number(r.billed_qty) + qn > Number(r.received_qty)) warn.push(`Line ${r.line_no} bills more than has been received`);
      if (Number(r.billed_qty) + qn > Number(r.ordered_qty)) warn.push(`Line ${r.line_no} bills more than was ordered`);
      if (toUnits(v.p)! > toUnits(String(r.unit_price))!) warn.push(`Line ${r.line_no} price is above the PO`);
      if (toUnits(v.t) !== toUnits(String(r.tax_percent))) warn.push(`Line ${r.line_no} tax differs from the PO`);
    }
    const fr = toCents(f.freight), ch = toCents(f.charges);
    if (fr === null || ch === null) bad ||= "Freight and charges must be dollar amounts.";
    else {
      total += fr + ch;
      if (!credit && fr > centsOf(po.freight)) warn.push("Freight is above the PO");
      if (!credit && ch > centsOf(po.additional_charges)) warn.push("Charges are above the PO");
    }
    return { total, warn, bad };
  }, [picked, ln, f.freight, f.charges, credit, po]);

  const save = async () => {
    if (!f.ref.trim()) { setErr(`Enter the vendor's ${credit ? "credit note" : "invoice"} number.`); return; }
    if (preview.bad) { setErr(preview.bad); return; }
    if (preview.total <= 0n) { setErr("Enter at least one line, freight or charge."); return; }
    setBusy(true); setErr("");
    try {
      const r = await rpc<{ number: string; status: string; exceptions: Exception[] }>("record_vendor_invoice", {
        p_client_key: key.current, p_po: po.id, p_kind: kind,
        p_header: { vendor_ref: f.ref.trim(), invoice_date: f.date, received_on: f.received || null, due_date: f.due || null,
          freight: f.freight.replace(/,/g, "").trim() || "0", additional_charges: f.charges.replace(/,/g, "").trim() || "0",
          retainage_percent: credit ? "0" : f.retainage.trim() || "0", notes: f.notes.trim() || null },
        p_lines: picked.map((r) => ({ line_key: r.line_key, quantity: ln[r.line_key].q.replace(/,/g, "").trim(),
          unit_price: ln[r.line_key].p.replace(/,/g, "").trim(), tax_percent: ln[r.line_key].t.trim() })),
      });
      toast(r.status === "on_hold" ? `${r.number} recorded and on hold: ${r.exceptions.length} to check` : `${r.number} recorded`, r.status === "on_hold");
      onDone();
    } catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  };
  const avail = credit ? rows.filter((r) => Number(r.billed_qty) > 0) : rows;

  return (
    <Modal title={`${credit ? "Credit note" : "Invoice"} on ${po.po_number}`} onClose={onClose} wide
      footer={<><span className="num" style={{ marginRight: "auto", fontWeight: 600 }}>Total {credit ? "-" : ""}{fmtCents(preview.total)}</span>
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn pri" disabled={busy} onClick={save}>{busy ? "Saving" : credit ? "Record credit note" : "Record invoice"}</button></>}>
      <div className="fg" style={{ gridTemplateColumns: "repeat(3,minmax(0,1fr))", marginBottom: 14 }}>
        <Field label={credit ? "Vendor credit note number" : "Vendor invoice number"} req><input className="inp" maxLength={60} value={f.ref} onChange={set("ref")} autoFocus /></Field>
        <Field label={credit ? "Credit note date" : "Invoice date"} req><input className="inp" type="date" max={today()} value={f.date} onChange={set("date")} /></Field>
        <Field label="Received on"><input className="inp" type="date" max={today()} value={f.received} onChange={set("received")} /></Field>
        {!credit && <Field label="Due date" hint={`Blank uses the vendor's terms (${po.payment_terms})`}><input className="inp" type="date" value={f.due} onChange={set("due")} /></Field>}
        <Field label="Freight"><input className="inp r num" inputMode="decimal" placeholder="0.00" value={f.freight} onChange={set("freight")} /></Field>
        <Field label="Other charges"><input className="inp r num" inputMode="decimal" placeholder="0.00" value={f.charges} onChange={set("charges")} /></Field>
        {!credit && <Field label="Retainage %" hint="Held back from payment"><input className="inp r num" inputMode="decimal" placeholder="0" value={f.retainage} onChange={set("retainage")} /></Field>}
      </div>
      {avail.length === 0 ? <p className="muted">Nothing has been billed yet.</p> : <>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
          <b style={{ fontSize: 13 }}>Lines</b>
          {!credit && <button className="btn sm ghost" onClick={() => setLn(Object.fromEntries(rows.map((r) => {
            const due = Math.max(Number(r.received_qty) - Number(r.billed_qty), 0);
            return [r.line_key, { ...ln[r.line_key], q: due > 0 ? String(due) : "" }];
          })))}>Fill received, not yet billed</button>}
        </div>
        <div className="tw"><table className="t">
          <thead><tr><th>#</th><th>Item</th><th className="r">Ordered</th><th className="r">Received</th><th className="r">Billed</th>
            <th className="r" style={{ width: 100 }}>{credit ? "Credit qty" : "Qty"}</th><th className="r" style={{ width: 120 }}>Unit price</th><th className="r" style={{ width: 96 }}>Tax %</th></tr></thead>
          <tbody>{avail.map((r) => {
            const v = ln[r.line_key];
            const qn = Number((v.q || "0").replace(/,/g, ""));
            const qtyBad = credit ? qn > Number(r.billed_qty) : Number(r.billed_qty) + qn > Number(r.received_qty);
            const priceBad = !credit && toUnits(v.p) !== null && toUnits(v.p)! > toUnits(String(r.unit_price))!;
            const taxBad = !credit && toUnits(v.t) !== toUnits(String(r.tax_percent));
            const red = { borderColor: "var(--red)" };
            return (
              <tr key={r.line_key}>
                <td className="num">{r.line_no}</td>
                <td style={{ whiteSpace: "normal" }}>{r.description}</td>
                <td className="r num">{qty(r.ordered_qty)} {r.unit}</td>
                <td className="r num">{qty(r.received_qty)}</td>
                <td className="r num">{qty(r.billed_qty)}</td>
                <td className="r"><input className="inp r num" inputMode="decimal" aria-label={`Line ${r.line_no} quantity`} placeholder="0"
                  style={qn > 0 && qtyBad ? red : undefined} value={v.q} onChange={(e) => setL(r.line_key, "q", e.target.value)} /></td>
                <td className="r"><input className="inp r num" inputMode="decimal" aria-label={`Line ${r.line_no} unit price`}
                  style={priceBad ? red : undefined} value={v.p} onChange={(e) => setL(r.line_key, "p", e.target.value)} /></td>
                <td className="r"><input className="inp r num" inputMode="decimal" aria-label={`Line ${r.line_no} tax`}
                  style={taxBad ? red : undefined} value={v.t} onChange={(e) => setL(r.line_key, "t", e.target.value)} /></td>
              </tr>);
          })}</tbody>
        </table></div>
      </>}
      {preview.warn.length > 0 && <div className="callout amber"><div><b>This will go on hold.</b> {preview.warn.join(". ")}. Someone with reconciliation rights reviews it before payment.</div></div>}
      <Field label="Notes"><textarea className="inp" maxLength={2000} value={f.notes} onChange={set("notes")} /></Field>
      {err && <div className="err" role="alert" style={{ marginTop: 12 }}>{err}</div>}
    </Modal>
  );
}

function ActModal({ inv, what, onClose, onDone }: { inv: Invoice; what: "release" | "reject" | "void"; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const save = async () => {
    setBusy(true); setErr("");
    try {
      if (what === "void") await rpc("void_vendor_invoice", { p_id: inv.id, p_reason: reason.trim() });
      else await rpc("decide_vendor_invoice", { p_id: inv.id, p_decision: what, p_reason: reason.trim() });
      toast(`${inv.number} ${{ release: "released for payment", reject: "rejected", void: "voided" }[what]}`); onDone();
    } catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  };
  const T = {
    release: { title: `Release ${inv.number} for payment?`, btn: "Release", note: "Say why it's fine to pay despite the mismatch.", label: "Reason for releasing" },
    reject: { title: `Reject ${inv.number}?`, btn: "Reject", note: "It stops counting as invoiced. The vendor's number can be used again on a corrected invoice.", label: "Reason for rejecting" },
    void: { title: `Void ${inv.number}?`, btn: "Void", note: "Use this for a document entered by mistake. It stays on record, marked voided.", label: "Reason" },
  }[what];
  return (
    <Modal title={T.title} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Cancel</button><button className={`btn ${what === "release" ? "pri" : "danger"}`} disabled={busy || !reason.trim()} onClick={save}>{busy ? "Working" : T.btn}</button></>}>
      <p className="muted" style={{ marginTop: 0 }}>{T.note}</p>
      {what === "release" && inv.exceptions.length > 0 && <ul className="exc">{inv.exceptions.map((e, n) => <li key={n}>{e.message}</li>)}</ul>}
      <Field label={T.label} req><textarea className="inp" maxLength={2000} value={reason} onChange={(e) => setReason(e.target.value)} autoFocus /></Field>
      {err && <div className="err" role="alert" style={{ marginTop: 12 }}>{err}</div>}
    </Modal>
  );
}
