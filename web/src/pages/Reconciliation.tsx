import { useState } from "react";
import { Link } from "react-router-dom";
import { Shell } from "../components/Shell";
import { Badge, Empty, ErrorBox, Field, Kpi, Loading, Modal, useToast } from "../components/ui";
import { useAuth } from "../lib/auth";
import { db, loadPeople, q, useLoad } from "../lib/data";
import { fdate, fdatetime, personName } from "../lib/format";
import { centsOf, fmtCents, money } from "../lib/money";
import { errText, rpc } from "../lib/supabase";

export type ReconItem = { id: string; po_id: string; project_id: string; vendor_id: string; kind: string; line_no: number | null;
  amount: number; message: string; status: "open" | "resolved" | "cleared"; opened_at: string; updated_at: string;
  resolved_by: string | null; resolved_at: string | null; resolution: string | null; cleared_at: string | null;
  purchase_orders?: { po_number: string } | null; vendors?: { name: string } | null };
type PoRecon = { po_id: string; po_number: string; project_id: string; job_number: string; vendor_name: string; status: string;
  committed_amount: number; received_amount: number; invoiced_amount: number; paid_amount: number; on_hold_amount: number;
  unbilled_amount: number; open_amount: number; open_items: number; ready_to_close: boolean };
type VendorBalance = { vendor_id: string; vendor_name: string; invoiced_amount: number; paid_amount: number; balance: number;
  open_parts: number; balanced: boolean };

export const RECON_KIND: Record<string, string> = {
  billed_not_received: "Billed, not received",
  billed_over_ordered: "Billed past the order",
  over_committed: "Invoiced past the PO",
  vendor_credit: "Vendor owes us",
};

type View = "open" | "pos" | "vendors" | "history";

export function ReconciliationPage() {
  const { can } = useAuth();
  const [view, setView] = useState<View>("open");
  const [resolving, setResolving] = useState<ReconItem | null>(null);
  const [closing, setClosing] = useState<PoRecon | null>(null);
  const { data, error, loading, reload } = useLoad(async () => {
    const [items, pos, vendors, people] = await Promise.all([
      q<ReconItem[]>(db.from("reconciliation_items").select("*, purchase_orders(po_number), vendors(name)")
        .order("opened_at", { ascending: false }).limit(500)),
      q<PoRecon[]>(db.from("po_reconciliation").select("*").order("po_number")),
      q<VendorBalance[]>(db.from("vendor_balances").select("*").order("vendor_name")),
      loadPeople(),
    ]);
    return { items, pos, vendors, people };
  }, []);

  const open = (data?.items || []).filter((x) => x.status === "open");
  const done = (data?.items || []).filter((x) => x.status !== "open");
  const pos = (data?.pos || []).filter((x) => x.status !== "closed");
  const ready = pos.filter((x) => x.ready_to_close);
  const unbilled = pos.reduce((a, x) => a + centsOf(x.unbilled_amount), 0n);
  const offLedger = (data?.vendors || []).filter((x) => !x.balanced);
  const tabs: [View, string, number][] = [["open", "Open items", open.length], ["pos", "Purchase orders", pos.length],
    ["vendors", "Vendor balances", data?.vendors.length || 0], ["history", "History", done.length]];

  return (
    <Shell crumbs={[["Reconciliation"]]}>
      <div className="ph">
        <div><h1>Reconciliation</h1><p>Each PO is checked for what was ordered, received, billed and paid. Anything that doesn't add up stays open here until someone accepts it with a reason or the records catch up.</p></div>
      </div>
      {loading && !data ? <Loading /> : error || !data ? <ErrorBox msg={error || ""} retry={reload} /> : <>
        <div className="grid g4" style={{ marginBottom: 16 }}>
          <Kpi l="Open items" v={String(open.length)} s={fmtCents(open.reduce((a, x) => a + centsOf(x.amount), 0n), false) + " in differences"} color="var(--red)" />
          <Kpi l="Received, not billed" v={fmtCents(unbilled, false)} s={(() => { const n = pos.filter((x) => Number(x.unbilled_amount) > 0).length; return n === 1 ? "1 PO waiting on an invoice" : `${n} POs waiting on an invoice`; })()} color="var(--amber, #b7791f)" />
          <Kpi l="Ready to close" v={String(ready.length)} s="Received, billed and paid" color="var(--green, #16794c)" />
          <Kpi l="Vendor ledgers" v={offLedger.length ? `${offLedger.length} off` : "Balanced"} s={`${data.vendors.length} ${data.vendors.length === 1 ? "vendor" : "vendors"} with invoices`} color={offLedger.length ? "var(--red)" : "var(--accent)"} />
        </div>
        <div role="tablist" style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 12 }}>
          {tabs.map(([k, l, n]) => (
            <button key={k} role="tab" aria-selected={view === k} className={`btn sm ${view === k ? "pri" : "ghost"}`} onClick={() => setView(k)}>
              {l} <span className="faint" style={view === k ? { color: "inherit", opacity: 0.8 } : undefined}>{n}</span></button>))}
        </div>

        {view === "open" && <div className="card">
          <div className="card-h"><h2>Open items</h2></div>
          {open.length === 0 ? <Empty>Nothing open. Every PO adds up.</Empty> : (
            <div className="tw"><table className="t cards">
              <thead><tr><th>PO</th><th>Vendor</th><th>Problem</th><th className="r">Difference</th><th>Since</th><th><span className="sr">Actions</span></th></tr></thead>
              <tbody>{open.map((x) => (
                <tr key={x.id}>
                  <td data-l="PO"><Link className="idlink" to={`/purchase-orders/${x.po_id}`}>{x.purchase_orders?.po_number}</Link></td>
                  <td data-l="Vendor" className="desc">{x.vendors?.name}</td>
                  <td data-l="Problem"><b style={{ fontWeight: 600 }}>{RECON_KIND[x.kind]}</b><div className="faint" style={{ fontSize: 12.5 }}>{x.message}</div></td>
                  <td data-l="Difference" className="r num">{money(x.amount)}</td>
                  <td data-l="Since">{fdate(x.opened_at)}</td>
                  <td className="r">{can("reconcile.resolve") && <button className="btn sm" onClick={() => setResolving(x)}>Accept</button>}</td>
                </tr>))}</tbody>
            </table></div>)}
        </div>}

        {view === "pos" && <div className="card">
          <div className="card-h"><h2>Purchase orders</h2></div>
          {pos.length === 0 ? <Empty>No open POs.</Empty> : (
            <div className="tw"><table className="t cards">
              <thead><tr><th>PO</th><th className="r">Committed</th><th className="r">Received</th><th className="r">Invoiced</th><th className="r">Paid</th>
                <th className="r">Not billed</th><th className="r">Open to pay</th><th>State</th><th><span className="sr">Actions</span></th></tr></thead>
              <tbody>{pos.map((x) => (
                <tr key={x.po_id}>
                  <td data-l="PO"><Link className="idlink" to={`/purchase-orders/${x.po_id}`}>{x.po_number}</Link><div className="faint" style={{ fontSize: 12 }}>{x.vendor_name}</div></td>
                  <td data-l="Committed" className="r num">{money(x.committed_amount)}</td>
                  <td data-l="Received" className="r num">{money(x.received_amount)}</td>
                  <td data-l="Invoiced" className="r num">{money(x.invoiced_amount)}{Number(x.on_hold_amount) > 0 && <div className="faint" style={{ fontSize: 12 }}>{money(x.on_hold_amount)} on hold</div>}</td>
                  <td data-l="Paid" className="r num">{money(x.paid_amount)}</td>
                  <td data-l="Not billed" className="r num">{Number(x.unbilled_amount) > 0 ? money(x.unbilled_amount) : "-"}</td>
                  <td data-l="Open to pay" className="r num" style={Number(x.open_amount) < 0 ? { color: "var(--red)" } : undefined}>{Number(x.open_amount) !== 0 ? money(x.open_amount) : "-"}</td>
                  <td data-l="State">{x.open_items > 0 ? <Badge s="rejected" text={`${x.open_items} open`} />
                    : x.ready_to_close ? <Badge s="approved" text="Ready to close" /> : <Badge s={x.status} />}</td>
                  <td className="r">{x.ready_to_close && can("po.close") && <button className="btn sm" onClick={() => setClosing(x)}>Close PO</button>}</td>
                </tr>))}</tbody>
            </table></div>)}
        </div>}

        {view === "vendors" && <div className="card">
          <div className="card-h"><h2>Vendor balances</h2></div>
          {data.vendors.length === 0 ? <Empty>No vendor invoices yet.</Empty> : <>
            <div className="tw"><table className="t cards">
              <thead><tr><th>Vendor</th><th className="r">Invoiced, less credits</th><th className="r">Paid</th><th className="r">Balance</th><th>Ledger check</th></tr></thead>
              <tbody>{data.vendors.map((x) => (
                <tr key={x.vendor_id}>
                  <td data-l="Vendor" className="desc">{x.vendor_name}</td>
                  <td data-l="Invoiced" className="r num">{money(x.invoiced_amount)}</td>
                  <td data-l="Paid" className="r num">{money(x.paid_amount)}</td>
                  <td data-l="Balance" className="r num" style={Number(x.balance) < 0 ? { color: "var(--red)" } : undefined}>{money(x.balance)}{Number(x.balance) < 0 && <div className="faint" style={{ fontSize: 12 }}>Vendor owes us</div>}</td>
                  <td data-l="Ledger check">{x.balanced ? <Badge s="approved" text="Balanced" />
                    : <Badge s="rejected" text={`Off by ${money(Number(x.balance) - Number(x.open_parts))}`} />}</td>
                </tr>))}</tbody>
            </table></div>
            <p className="faint" style={{ fontSize: 12.5, margin: "10px 16px 14px" }}>The ledger check adds up what is still open on each invoice and credit note and compares it to invoiced less paid. They should match to the cent.</p>
          </>}
        </div>}

        {view === "history" && <div className="card">
          <div className="card-h"><h2>History</h2></div>
          {done.length === 0 ? <Empty>Nothing accepted or cleared yet.</Empty> : (
            <div className="tw"><table className="t cards">
              <thead><tr><th>PO</th><th>Problem</th><th className="r">Difference</th><th>Outcome</th></tr></thead>
              <tbody>{done.map((x) => (
                <tr key={x.id}>
                  <td data-l="PO"><Link className="idlink" to={`/purchase-orders/${x.po_id}`}>{x.purchase_orders?.po_number}</Link></td>
                  <td data-l="Problem"><b style={{ fontWeight: 600 }}>{RECON_KIND[x.kind]}</b><div className="faint" style={{ fontSize: 12.5 }}>{x.message}</div></td>
                  <td data-l="Difference" className="r num">{money(x.amount)}</td>
                  <td data-l="Outcome">{x.status === "resolved"
                    ? <><Badge s="approved" text="Accepted" /> <span className="faint" style={{ fontSize: 12.5 }}>{personName(data.people[x.resolved_by || ""])}, {fdatetime(x.resolved_at)}</span>
                      <div style={{ fontSize: 12.5 }}>{x.resolution}</div></>
                    : <><Badge s="closed" text="Cleared" /> <span className="faint" style={{ fontSize: 12.5 }}>{fdatetime(x.cleared_at)}, the records caught up</span></>}</td>
                </tr>))}</tbody>
            </table></div>)}
        </div>}
      </>}
      {resolving && <ResolveModal item={resolving} onClose={() => setResolving(null)} onDone={() => { setResolving(null); reload(); }} />}
      {closing && <ClosePoModal po={closing} onClose={() => setClosing(null)} onDone={() => { setClosing(null); reload(); }} />}
    </Shell>
  );
}

export function ResolveModal({ item, onClose, onDone }: { item: ReconItem; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const run = async () => {
    setBusy(true); setErr("");
    try { await rpc("resolve_reconciliation_item", { p_id: item.id, p_reason: reason.trim() }); toast("Difference accepted"); onDone(); }
    catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  };
  return (
    <Modal title={`Accept a difference on ${item.purchase_orders?.po_number || "this PO"}`} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn pri" disabled={busy || reason.trim().length < 2} onClick={run}>{busy ? "Saving" : "Accept"}</button></>}>
      <p style={{ marginTop: 0 }}><b style={{ fontWeight: 600 }}>{RECON_KIND[item.kind]}, {money(item.amount)}</b><br />{item.message}</p>
      <p className="faint" style={{ fontSize: 12.5 }}>Accepting records your name and reason. If the difference grows later, it opens again.</p>
      <Field label="Reason" req><textarea className="inp" rows={3} maxLength={2000} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      {err && <div className="err" role="alert" style={{ marginTop: 12 }}>{err}</div>}
    </Modal>
  );
}

function ClosePoModal({ po, onClose, onDone }: { po: PoRecon; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [reason, setReason] = useState("Received, billed and paid");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const run = async () => {
    setBusy(true); setErr("");
    try { await rpc("close_po", { p_po: po.po_id, p_reason: reason.trim() }); toast(`${po.po_number} closed`); onDone(); }
    catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  };
  return (
    <Modal title={`Close ${po.po_number}`} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn pri" disabled={busy || !reason.trim()} onClick={run}>{busy ? "Closing" : "Close PO"}</button></>}>
      <p style={{ marginTop: 0 }}>{money(po.committed_amount)} committed, {money(po.received_amount)} received, {money(po.invoiced_amount)} invoiced and {money(po.paid_amount)} paid.</p>
      <Field label="Reason" req><input className="inp" maxLength={2000} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      {err && <div className="err" role="alert" style={{ marginTop: 12 }}>{err}</div>}
    </Modal>
  );
}
