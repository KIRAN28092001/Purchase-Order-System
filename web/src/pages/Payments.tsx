import { useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Shell } from "../components/Shell";
import { DocumentsCard } from "../components/Documents";
import { Badge, Empty, ErrorBox, Field, Icon, Kpi, Loading, Modal, useToast } from "../components/ui";
import { useAuth } from "../lib/auth";
import { db, loadPeople, q, useLoad, type Profile } from "../lib/data";
import { fdate, fdatetime, personName, today } from "../lib/format";
import { centsOf, fmtCents, money, toCents } from "../lib/money";
import { errText, rpc } from "../lib/supabase";

export type Payment = { id: string; vendor_id: string; number: string; paid_on: string; method: string; reference: string | null;
  amount: number; notes: string | null; status: "posted" | "voided"; voided_by: string | null; voided_at: string | null;
  void_reason: string | null; created_by: string; created_at: string; vendors?: { name: string } | null };
type Application = { id: string; payment_id: string; invoice_id: string; portion: "payable" | "retainage"; amount: number;
  vendor_invoices?: { number: string; kind: string; vendor_ref: string; po_id: string } | null };
export type Payable = { invoice_id: string; number: string; kind: "invoice" | "credit_note"; vendor_ref: string; vendor_id: string;
  vendor_name: string; po_id: string; po_number: string; job_number: string; invoice_date: string; due_date: string;
  total: number; open_payable: number; open_retainage: number; credit_open: number; created_by: string };

export const METHODS: Record<string, string> = { check: "Check", ach: "ACH", wire: "Wire", card: "Card", other: "Other" };

export function PaymentsPage() {
  const { can } = useAuth();
  const [paying, setPaying] = useState(false);
  const [showing, setShowing] = useState<Payment | null>(null);
  const { data, error, loading, reload } = useLoad(async () => {
    const [payments, payables, people, sod] = await Promise.all([
      q<Payment[]>(db.from("payments").select("*, vendors(name)").order("created_at", { ascending: false }).limit(300)),
      q<Payable[]>(db.from("payables").select("*").order("due_date")),
      loadPeople(),
      q<{ value: unknown }[]>(db.from("app_settings").select("value").eq("key", "payment_separation_of_duties")),
    ]);
    return { payments, payables, people, sod: sod[0]?.value !== false };
  }, []);

  const p = data?.payables || [];
  const sum = (xs: Payable[], k: "open_payable" | "open_retainage" | "credit_open") => xs.reduce((a, x) => a + centsOf(x[k]), 0n);
  const due = p.filter((x) => x.kind === "invoice");
  const late = due.filter((x) => x.due_date < today() && Number(x.open_payable) > 0);
  const month = today().slice(0, 7);
  const paidMonth = (data?.payments || []).filter((x) => x.status === "posted" && x.paid_on.startsWith(month))
    .reduce((a, x) => a + centsOf(x.amount), 0n);

  return (
    <Shell crumbs={[["Payments"]]}>
      <div className="ph">
        <div><h1>Payments</h1><p>Payments to vendors, applied to approved invoices. Open credit notes come off the amount paid.</p></div>
        {can("payment.record") && <div className="acts"><button className="btn pri" onClick={() => setPaying(true)}><Icon n="plus" />Record payment</button></div>}
      </div>
      {loading && !data ? <Loading /> : error || !data ? <ErrorBox msg={error || ""} retry={reload} /> : <>
        <div className="grid g4" style={{ marginBottom: 16 }}>
          <Kpi l="Open to pay" v={fmtCents(sum(due, "open_payable") - sum(p, "credit_open"), false)} s={`${due.filter((x) => Number(x.open_payable) > 0).length} invoices, less open credits`} color="var(--accent)" />
          <Kpi l="Past due" v={fmtCents(sum(late, "open_payable"), false)} s={`${late.length} past the due date`} color="var(--red)" />
          <Kpi l="Retainage held" v={fmtCents(sum(due, "open_retainage"), false)} s="Not yet released" color="#6b7280" />
          <Kpi l="Paid this month" v={fmtCents(paidMonth, false)} s={new Date().toLocaleString("en-US", { month: "long", year: "numeric" })} color="var(--green, #16794c)" />
        </div>
        <div className="card">
          <div className="card-h"><h3>Payments</h3></div>
          {data.payments.length === 0 ? <Empty>No payments yet.</Empty> : (
            <div className="tw"><table className="t cards">
              <thead><tr><th>Number</th><th>Vendor</th><th>Paid on</th><th>Method</th><th className="r">Amount</th><th>Status</th></tr></thead>
              <tbody>{data.payments.map((x) => (
                <tr key={x.id} data-s={x.status === "voided" ? "voided" : "paid"} style={{ opacity: x.status === "voided" ? 0.6 : 1 }}>
                  <td data-l="Number"><a href="#" className="idlink" onClick={(e) => { e.preventDefault(); setShowing(x); }}>{x.number}</a></td>
                  <td data-l="Vendor" className="desc">{x.vendors?.name}</td>
                  <td data-l="Paid on">{fdate(x.paid_on)}</td>
                  <td data-l="Method">{METHODS[x.method]}{x.reference && <span className="faint"> {x.reference}</span>}</td>
                  <td data-l="Amount" className="r num">{money(x.amount)}</td>
                  <td data-l="Status">{x.status === "voided" ? <Badge s="voided" /> : <Badge s="approved" text="Posted" />}</td>
                </tr>))}</tbody>
            </table></div>)}
        </div>
      </>}
      {paying && data && <PayModal payables={data.payables} sod={data.sod} onClose={() => setPaying(false)} onDone={() => { setPaying(false); reload(); }} />}
      {showing && data && <PaymentModal payment={showing} people={data.people} onClose={() => setShowing(null)} onDone={() => { setShowing(null); reload(); }} />}
    </Shell>
  );
}

function PayModal({ payables, sod, onClose, onDone }: { payables: Payable[]; sod: boolean; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const { access } = useAuth();
  const key = useRef(crypto.randomUUID());
  const vendors = [...new Map(payables.map((x) => [x.vendor_id, x.vendor_name])).entries()].sort((a, b) => a[1].localeCompare(b[1]));
  const [vendor, setVendor] = useState(vendors[0]?.[0] || "");
  const [f, setF] = useState({ date: today(), method: "check", ref: "", notes: "" });
  const [amt, setAmt] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const rows = payables.filter((x) => x.vendor_id === vendor);
  const blocked = (x: Payable) => sod && x.kind === "invoice" && x.created_by === access?.user_id;
  // One input per open portion: k = invoice_id + ":" + portion.
  const slots = rows.flatMap((x) => x.kind === "credit_note"
    ? [{ k: `${x.invoice_id}:payable`, x, portion: "payable" as const, open: x.credit_open, credit: true }]
    : [...(Number(x.open_payable) > 0 ? [{ k: `${x.invoice_id}:payable`, x, portion: "payable" as const, open: x.open_payable, credit: false }] : []),
       ...(Number(x.open_retainage) > 0 ? [{ k: `${x.invoice_id}:retainage`, x, portion: "retainage" as const, open: x.open_retainage, credit: false }] : [])]);
  const calc = useMemo(() => {
    let net = 0n; let bad = "";
    for (const s of slots) {
      const v = (amt[s.k] || "").trim();
      if (!v) continue;
      const c = toCents(v);
      if (c === null || c === 0n) { bad ||= `${s.x.number}: enter a dollar amount.`; continue; }
      if (c > centsOf(s.open)) bad ||= `${s.x.number}: only ${money(s.open)} is open.`;
      net += s.credit ? -c : c;
    }
    return { net, bad };
  }, [slots, amt]);
  const fillDue = () => {
    const next: Record<string, string> = {};
    let inv = 0n;
    for (const s of slots) if (!s.credit && s.portion === "payable" && !blocked(s.x)) { next[s.k] = String(Number(s.open)); inv += centsOf(s.open); }
    // Use credits up to what the invoices cover.
    for (const s of slots) if (s.credit && inv > 0n) {
      const use = centsOf(s.open) < inv ? centsOf(s.open) : inv;
      next[s.k] = fmtCents(use).replace(/[$,]/g, ""); inv -= use;
    }
    setAmt(next);
  };
  const save = async () => {
    const used = slots.filter((s) => (amt[s.k] || "").trim() !== "");
    if (used.length === 0) { setErr("Enter an amount on at least one invoice."); return; }
    if (calc.bad) { setErr(calc.bad); return; }
    if (calc.net <= 0n) { setErr("Credits can't be more than the invoices they are used against."); return; }
    if (f.method === "check" && !f.ref.trim()) { setErr("Enter the check number."); return; }
    setBusy(true); setErr("");
    try {
      const r = await rpc<{ number: string }>("record_payment", {
        p_client_key: key.current, p_vendor: vendor,
        p_payment: { paid_on: f.date, method: f.method, reference: f.ref.trim() || null, notes: f.notes.trim() || null,
          amount: fmtCents(calc.net).replace(/[$,]/g, "") },
        p_lines: used.map((s) => ({ invoice_id: s.x.invoice_id, portion: s.portion, amount: amt[s.k].replace(/,/g, "").trim() })),
      });
      toast(`${r.number} recorded for ${fmtCents(calc.net)}`); onDone();
    } catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  };

  return (
    <Modal title="Record payment" onClose={onClose} wide
      footer={<><span className="num" style={{ marginRight: "auto", fontWeight: 600 }}>Amount paid {fmtCents(calc.net < 0n ? 0n : calc.net)}</span>
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn pri" disabled={busy || !vendor} onClick={save}>{busy ? "Saving" : "Record payment"}</button></>}>
      {vendors.length === 0 ? <p className="muted" style={{ marginTop: 0 }}>Nothing is open to pay. Approved invoices show up here.</p> : <>
        <div className="fg" style={{ gridTemplateColumns: "repeat(4,minmax(0,1fr))", marginBottom: 14 }}>
          <Field label="Vendor" req className="span2"><select className="sel" style={{ width: "100%" }} value={vendor} onChange={(e) => { setVendor(e.target.value); setAmt({}); }}>
            {vendors.map(([id, n]) => <option key={id} value={id}>{n}</option>)}</select></Field>
          <Field label="Paid on" req><input className="inp" type="date" max={today()} value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
          <Field label="Method" req><select className="sel" style={{ width: "100%" }} value={f.method} onChange={(e) => setF({ ...f, method: e.target.value })}>
            {Object.entries(METHODS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
          <Field label={f.method === "check" ? "Check number" : "Reference"} req={["check", "ach", "wire"].includes(f.method)} className="span2">
            <input className="inp" maxLength={60} value={f.ref} onChange={(e) => setF({ ...f, ref: e.target.value })} /></Field>
          <Field label="Notes" className="span2"><input className="inp" maxLength={2000} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
        </div>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
          <b style={{ fontSize: 13 }}>Apply to</b>
          <button className="btn sm ghost" onClick={fillDue}>Pay everything open, use credits</button>
        </div>
        <div className="tw"><table className="t">
          <thead><tr><th>Document</th><th>PO</th><th>Due</th><th>For</th><th className="r">Open</th><th className="r" style={{ width: 140 }}>Apply</th></tr></thead>
          <tbody>{slots.map((s) => {
            const lock = blocked(s.x);
            return (
              <tr key={s.k}>
                <td>{s.x.number}<div className="faint" style={{ fontSize: 12 }}>{s.credit ? "Credit note" : "Invoice"} {s.x.vendor_ref}</div></td>
                <td className="num">{s.x.po_number}<div className="faint" style={{ fontSize: 12 }}>{s.x.job_number}</div></td>
                <td style={s.x.kind === "invoice" && s.x.due_date < today() ? { color: "var(--red)" } : undefined}>{s.x.kind === "invoice" ? fdate(s.x.due_date) : ""}</td>
                <td>{s.credit ? "Credit to use" : s.portion === "retainage" ? "Retainage release" : "Payable"}</td>
                <td className="r num">{s.credit ? "-" : ""}{money(s.open)}</td>
                <td className="r">{lock ? <span className="faint" style={{ fontSize: 12 }}>You recorded it</span> :
                  <input className="inp r num" inputMode="decimal" placeholder="0.00" style={{ minWidth: 120 }} aria-label={`${s.x.number} ${s.portion} amount`}
                    value={amt[s.k] || ""} onChange={(e) => setAmt({ ...amt, [s.k]: e.target.value })} />}</td>
              </tr>);
          })}</tbody>
        </table></div>
        {sod && slots.some((s) => blocked(s.x)) && <p className="faint" style={{ fontSize: 12.5 }}>Someone other than the person who recorded an invoice has to pay it.</p>}
      </>}
      {err && <div className="err" role="alert" style={{ marginTop: 12 }}>{err}</div>}
    </Modal>
  );
}

function PaymentModal({ payment, people, onClose, onDone }: { payment: Payment; people: Record<string, Profile>; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const { can } = useAuth();
  const [voiding, setVoiding] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const { data } = useLoad(() => q<Application[]>(db.from("payment_applications")
    .select("*, vendor_invoices(number, kind, vendor_ref, po_id)").eq("payment_id", payment.id)), [payment.id]);
  const run = async () => {
    setBusy(true); setErr("");
    try { await rpc("void_payment", { p_id: payment.id, p_reason: reason.trim() }); toast(`${payment.number} voided`); onDone(); }
    catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  };
  return (
    <Modal title={`${payment.number} · ${money(payment.amount)}`} onClose={onClose}
      footer={<>{payment.status === "posted" && can("payment.record") && !voiding && <button className="btn danger" style={{ marginRight: "auto" }} onClick={() => setVoiding(true)}>Void payment</button>}
        {voiding && <button className="btn danger" disabled={busy || !reason.trim()} onClick={run}>{busy ? "Voiding" : "Void payment"}</button>}
        <button className="btn" onClick={onClose}>Close</button></>}>
      <p className="muted" style={{ marginTop: 0 }}>{payment.vendors?.name} · {fdate(payment.paid_on)} · {METHODS[payment.method]}{payment.reference ? ` ${payment.reference}` : ""} · recorded by {personName(people[payment.created_by])}</p>
      {payment.status === "voided" && <div className="callout red" style={{ marginTop: 0 }}>Voided {fdatetime(payment.voided_at)} by {personName(people[payment.voided_by || ""])}: {payment.void_reason}</div>}
      <ul className="list">{(data || []).map((a) => (
        <li key={a.id}>
          <div style={{ flex: 1 }}><div className="t1"><Link to={`/purchase-orders/${a.vendor_invoices?.po_id}`}>{a.vendor_invoices?.number}</Link></div>
            <div className="t2">{a.vendor_invoices?.kind === "credit_note" ? "Credit used" : a.portion === "retainage" ? "Retainage released" : "Payable"} · {a.vendor_invoices?.vendor_ref}</div></div>
          <span className="num">{a.vendor_invoices?.kind === "credit_note" ? "-" : ""}{money(a.amount)}</span>
        </li>))}</ul>
      {payment.notes && <p className="muted">{payment.notes}</p>}
      <div className="flat" style={{ marginTop: 12 }}><DocumentsCard filter={{ entity_type: "payment", entity_id: payment.id }} people={people} labels={{}}
        targets={[{ entity_type: "payment", entity_id: payment.id, label: payment.number }]} /></div>
      {voiding && <div style={{ marginTop: 12 }}><p className="muted">The invoices it paid become open again. The payment stays on record, marked voided.</p>
        <Field label="Reason" req><textarea className="inp" maxLength={2000} value={reason} onChange={(e) => setReason(e.target.value)} autoFocus /></Field></div>}
      {err && <div className="err" role="alert" style={{ marginTop: 12 }}>{err}</div>}
    </Modal>
  );
}
