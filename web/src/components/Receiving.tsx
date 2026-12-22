import { useRef, useState } from "react";
import { useAuth } from "../lib/auth";
import type { Profile, Receipt, ReceiptLine, ReceivingLine } from "../lib/data";
import { fdate, personName, today } from "../lib/format";
import { money, toUnits } from "../lib/money";
import { errText, rpc } from "../lib/supabase";
import { Badge, Field, Modal, useToast } from "./ui";

export const qty = (v: number | string) => Number(v).toLocaleString("en-US", { maximumFractionDigits: 4 });

type Props = {
  po: { id: string; po_number: string; project_manager_id: string | null };
  rows: ReceivingLine[]; receipts: Receipt[]; lines: ReceiptLine[]; people: Record<string, Profile>;
  canReceive: boolean; canReturn: boolean; startOpen?: "receipt" | null; onChanged: () => void;
};

export function ReceivingCard({ po, rows, receipts, lines, people, canReceive, canReturn, startOpen, onChanged }: Props) {
  const { access, can } = useAuth();
  const [open, setOpen] = useState<"receipt" | "return" | null>(startOpen && canReceive ? startOpen : null);
  const [voiding, setVoiding] = useState<Receipt | null>(null);
  const byLine = Object.fromEntries(rows.map((r) => [r.line_key, r]));
  const totalOrdered = rows.reduce((a, r) => a + Number(r.line_total), 0);
  const totalReceived = rows.reduce((a, r) => a + Number(r.received_amount), 0);
  const mayVoid = (g: Receipt) => g.status === "posted" && can(g.kind === "return" ? "grn.return" : "grn.create")
    && (g.created_by === access?.user_id || access?.company_wide || po.project_manager_id === access?.user_id);

  if (rows.length === 0) return null;
  return (
    <div className="card">
      <div className="card-h"><h2>Receiving</h2>
        <div className="acts">
          {canReturn && <button className="btn sm" onClick={() => setOpen("return")}>Record return</button>}
          {canReceive && <button className="btn sm pri" onClick={() => setOpen("receipt")}>Receive goods</button>}
        </div></div>
      <div className="tw"><table className="t cards">
        <thead><tr><th>#</th><th>Item</th><th className="r">Ordered</th><th className="r">Received</th><th className="r">Returned</th><th className="r">Still due</th><th className="r">Value received</th></tr></thead>
        <tbody>{rows.map((r) => (
          <tr key={r.line_key}>
            <td data-l="#" className="num">{r.line_no}</td>
            <td data-l="Item" className="desc" style={{ whiteSpace: "normal", minWidth: 160 }}>{r.description}</td>
            <td data-l="Ordered" className="r num">{qty(r.ordered_qty)} {r.unit}</td>
            <td data-l="Received" className="r num">{qty(r.received_qty)}</td>
            <td data-l="Returned" className="r num">{Number(r.returned_qty) ? qty(r.returned_qty) : ""}</td>
            <td data-l="Still due" className="r num">{Number(r.remaining_qty) ? <b>{qty(r.remaining_qty)}</b> : <Badge s="received" text="Done" />}</td>
            <td data-l="Value received" className="r num">{money(r.received_amount)}</td>
          </tr>))}</tbody>
      </table></div>
      <div className="card-b faint" style={{ fontSize: 12.5, paddingTop: 10 }}>
        {money(totalReceived)} received of {money(totalOrdered)} in line items. Freight and other charges aren't received by line. Receiving doesn't change the PO total or commitment.
      </div>
      {receipts.length > 0 && (
        <ul className="list rlist" style={{ borderTop: "1px solid var(--border)" }}>
          {receipts.map((g) => {
            const gl = lines.filter((l) => l.receipt_id === g.id);
            return (
              <li key={g.id} style={{ alignItems: "flex-start", opacity: g.status === "voided" ? 0.6 : 1 }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="t1"><span className="num">{g.grn_number}</span> · {g.kind === "return" ? "Return" : "Receipt"} · {fdate(g.received_on)}{g.delivery_ref && <> · {g.delivery_ref}</>}</div>
                  <div className="t2">{gl.map((l) => `L${byLine[l.line_key]?.line_no ?? "?"} ${qty(l.quantity)}${l.condition_note ? ` (${l.condition_note})` : ""}`).join(", ")} · {personName(people[g.created_by])}</div>
                  {g.reason && <div className="t2">Reason: {g.reason}</div>}
                  {g.notes && <div className="t2" style={{ whiteSpace: "pre-line" }}>{g.notes}</div>}
                  {g.status === "voided" && <div className="t2">Voided {fdate(g.voided_at)} by {personName(people[g.voided_by || ""])}: {g.void_reason}</div>}
                </div>
                {g.status === "voided" ? <Badge s="voided" /> : <Badge s={g.kind === "return" ? "on_hold" : "received"} text={g.kind === "return" ? "Returned" : "Received"} />}
                {mayVoid(g) && <button className="btn sm ghost" onClick={() => setVoiding(g)}>Void</button>}
              </li>);
          })}
        </ul>)}
      {open && <ReceiveModal po={po} kind={open} rows={rows} onClose={() => setOpen(null)} onDone={() => { setOpen(null); onChanged(); }} />}
      {voiding && <VoidModal receipt={voiding} onClose={() => setVoiding(null)} onDone={() => { setVoiding(null); onChanged(); }} />}
    </div>
  );
}

function ReceiveModal({ po, kind, rows, onClose, onDone }: {
  po: Props["po"]; kind: "receipt" | "return"; rows: ReceivingLine[]; onClose: () => void; onDone: () => void;
}) {
  const toast = useToast();
  const key = useRef(crypto.randomUUID());
  const ret = kind === "return";
  const avail = rows.filter((r) => (ret ? Number(r.net_qty) > 0 : Number(r.remaining_qty) > 0));
  const [f, setF] = useState({ date: today(), ref: "", notes: "", reason: "" });
  const [q, setQ] = useState<Record<string, string>>({});
  const [note, setNote] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const max = (r: ReceivingLine) => Number(ret ? r.net_qty : r.remaining_qty);

  const save = async () => {
    const picked = avail.filter((r) => (q[r.line_key] || "").trim() !== "");
    if (picked.length === 0) { setErr("Enter a quantity on at least one line."); return; }
    for (const r of picked) {
      const u = toUnits(q[r.line_key]);
      if (u === null || u === 0n) { setErr(`Line ${r.line_no}: enter a number more than 0, up to 4 decimals.`); return; }
    }
    if (ret && !f.reason.trim()) { setErr("Give a reason for the return."); return; }
    if (f.date > today()) { setErr("The date can't be in the future."); return; }
    setBusy(true); setErr("");
    try {
      const r = await rpc<{ grn_number: string }>("record_goods_receipt", {
        p_client_key: key.current, p_po: po.id, p_kind: kind, p_received_on: f.date, p_delivery_ref: f.ref || null,
        p_notes: f.notes || null, p_reason: ret ? f.reason : null,
        p_lines: picked.map((r) => ({ line_key: r.line_key, quantity: q[r.line_key].replace(/,/g, "").trim(), condition_note: note[r.line_key] || null })),
      });
      toast(`${r.grn_number} recorded`);
      onDone();
    } catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  };

  return (
    <Modal title={ret ? `Return goods on ${po.po_number}` : `Receive goods on ${po.po_number}`} onClose={onClose} wide
      footer={<><button className="btn" onClick={onClose}>Cancel</button>
        <button className={`btn ${ret ? "danger" : "pri"}`} disabled={busy} onClick={save}>{busy ? "Saving" : ret ? "Record return" : "Record receipt"}</button></>}>
      <div className="fg" style={{ gridTemplateColumns: "repeat(2,minmax(0,1fr))", marginBottom: 14 }}>
        <Field label={ret ? "Returned on" : "Received on"} req><input className="inp" type="date" max={today()} value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
        <Field label={ret ? "Return reference" : "Packing slip or delivery ticket"}><input className="inp" maxLength={80} value={f.ref} onChange={(e) => setF({ ...f, ref: e.target.value })} /></Field>
        {ret && <Field label="Reason for the return" req className="span2"><input className="inp" maxLength={2000} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} placeholder="Damaged, wrong item, over-shipped" /></Field>}
      </div>
      {avail.length === 0 ? <p className="muted">{ret ? "Nothing has been received yet." : "Every line is fully received."}</p> : <>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
          <b style={{ fontSize: 13 }}>Quantities</b>
          {!ret && <button className="btn sm ghost" onClick={() => setQ(Object.fromEntries(avail.map((r) => [r.line_key, String(Number(r.remaining_qty))])))}>Fill everything still due</button>}
        </div>
        <div className="tw"><table className="t">
          <thead><tr><th>#</th><th>Item</th><th className="r">{ret ? "Received" : "Still due"}</th><th className="r" style={{ width: 120 }}>{ret ? "Return" : "Receive now"}</th><th style={{ width: 200 }}>Condition note</th></tr></thead>
          <tbody>{avail.map((r) => {
            const over = Number((q[r.line_key] || "0").replace(/,/g, "")) > max(r);
            return (
              <tr key={r.line_key}>
                <td className="num">{r.line_no}</td>
                <td style={{ whiteSpace: "normal" }}>{r.description}</td>
                <td className="r num">{qty(max(r))} {r.unit}</td>
                <td className="r"><input className="inp r num" inputMode="decimal" aria-label={`Line ${r.line_no} quantity`} style={over ? { borderColor: "var(--red)" } : undefined}
                  value={q[r.line_key] || ""} onChange={(e) => setQ({ ...q, [r.line_key]: e.target.value })} placeholder="0" /></td>
                <td><input className="inp" maxLength={500} aria-label={`Line ${r.line_no} condition`} value={note[r.line_key] || ""} onChange={(e) => setNote({ ...note, [r.line_key]: e.target.value })} /></td>
              </tr>);
          })}</tbody>
        </table></div>
        {!ret && <p className="faint" style={{ fontSize: 12.5 }}>Leave a line blank if none of it came. You can't receive more than was ordered.</p>}
      </>}
      <Field label="Notes"><textarea className="inp" maxLength={2000} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
      {err && <div className="err" role="alert" style={{ marginTop: 12 }}>{err}</div>}
    </Modal>
  );
}

function VoidModal({ receipt, onClose, onDone }: { receipt: Receipt; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const save = async () => {
    setBusy(true); setErr("");
    try { await rpc("void_goods_receipt", { p_receipt: receipt.id, p_reason: reason }); toast(`${receipt.grn_number} voided`); onDone(); }
    catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  };
  return (
    <Modal title={`Void ${receipt.grn_number}?`} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn danger" disabled={busy || !reason.trim()} onClick={save}>{busy ? "Voiding" : "Void"}</button></>}>
      <p className="muted" style={{ marginTop: 0 }}>Use this for a {receipt.kind === "return" ? "return" : "receipt"} entered by mistake. It stays on record, marked voided, and the quantities come off.</p>
      <Field label="Reason" req><textarea className="inp" maxLength={2000} value={reason} onChange={(e) => setReason(e.target.value)} autoFocus /></Field>
      {err && <div className="err" role="alert" style={{ marginTop: 12 }}>{err}</div>}
    </Modal>
  );
}
