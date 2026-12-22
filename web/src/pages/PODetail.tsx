import { useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { Shell } from "../components/Shell";
import { Badge, ErrorBox, Field, Icon, Modal, PageLoading, useToast } from "../components/ui";
import { PoStatus } from "../components/POTable";
import { ReceivingCard } from "../components/Receiving";
import { PoBudgetCard } from "../components/Budget";
import { Cell, Lifecycle } from "../components/Theatre";
import { InvoicesCard, type Balance, type Invoice, type InvoiceLine, type InvoicingLine } from "../components/Invoices";
import { db, loadPeople, q, useLoad, type CostCode, type Line, type PoSummary, type Profile, type Project, type Receipt, type ReceiptLine, type ReceivingLine, type Revision, type Step, type Vendor } from "../lib/data";
import { fdate, fdatetime, personName, revLabel } from "../lib/format";
import { money } from "../lib/money";
import { docsFn, errText, rpc } from "../lib/supabase";
import { useAuth } from "../lib/auth";
import { DocumentsCard, openPoPdf, type Target } from "../components/Documents";
import { RECON_KIND, ResolveModal, type ReconItem } from "./Reconciliation";

type PO = { id: string; po_number: string; project_id: string; vendor_id: string; department_id: string | null; requested_by: string;
  project_manager_id: string | null; status: string; approved_revision_no: number | null; approved_total: number;
  issued_at: string | null; closed_at: string | null; close_reason: string | null; voided_at: string | null; void_reason: string | null;
  created_by: string; created_at: string };
type Actions = { edit?: boolean; submit?: boolean; decide?: boolean; issue?: boolean; revise?: boolean; void?: boolean; close?: boolean; receive?: boolean; return?: boolean; invoice?: boolean; credit?: boolean; resolve?: boolean };
type History = { created_at: string; action: string; summary: string | null; actor_name: string | null; details: Record<string, unknown> };

type Dialog = null | { kind: "approve" | "reject" | "request_revision" | "submit" | "issue" | "revise" | "void" | "close" };

export function PODetailPage() {
  const { id = "" } = useParams();
  const [sp] = useSearchParams();
  const nav = useNavigate();
  const toast = useToast();
  const { can } = useAuth();
  const [revNo, setRevNo] = useState<number | null>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [resolving, setResolving] = useState<ReconItem | null>(null);

  const { data, error, loading, reload } = useLoad(async () => {
    const po = await q<PO>(db.from("purchase_orders").select("*").eq("id", id).single());
    const [sum, revs, project, vendor, people, codes, roles, actions, history] = await Promise.all([
      q<PoSummary>(db.from("po_summary").select("*").eq("id", id).single()),
      q<Revision[]>(db.from("po_revisions").select("*").eq("po_id", id).order("revision_no", { ascending: false })),
      q<Project>(db.from("projects").select("*").eq("id", po.project_id).single()),
      q<Vendor>(db.from("vendors").select("*").eq("id", po.vendor_id).single()),
      loadPeople(),
      q<CostCode[]>(db.from("cost_codes").select("*")),
      q<{ id: string; name: string }[]>(db.from("roles").select("id,name")),
      rpc<Actions>("po_actions", { p_po: id }),
      rpc<History[]>("po_history", { p_po: id }),
    ]);
    const revIds = revs.map((r) => r.id);
    const [lines, steps, receiving, receipts, invoicing, invoices, recon] = await Promise.all([
      q<Line[]>(db.from("po_lines").select("*").in("revision_id", revIds).order("line_no")),
      q<Step[]>(db.from("po_approval_steps").select("*").in("revision_id", revIds).order("round").order("level")),
      q<ReceivingLine[]>(db.from("po_receiving").select("*").eq("po_id", id).order("line_no")),
      q<Receipt[]>(db.from("goods_receipts").select("*").eq("po_id", id).order("created_at", { ascending: false })),
      q<InvoicingLine[]>(db.from("po_invoicing").select("*").eq("po_id", id).order("line_no")),
      q<Invoice[]>(db.from("vendor_invoices").select("*").eq("po_id", id).order("created_at", { ascending: false })),
      q<ReconItem[]>(db.from("reconciliation_items").select("*").eq("po_id", id).eq("status", "open").order("opened_at")),
    ]);
    const [ilines, balances] = invoices.length ? await Promise.all([
      q<InvoiceLine[]>(db.from("vendor_invoice_lines").select("*").in("invoice_id", invoices.map((i) => i.id))),
      q<Balance[]>(db.from("invoice_balances").select("*").eq("po_id", id))]) : [[], []];
    const rlines = receipts.length ? await q<ReceiptLine[]>(db.from("goods_receipt_lines").select("*").in("receipt_id", receipts.map((g) => g.id))) : [];
    return { po, sum, revs, project, vendor, people, codes: Object.fromEntries(codes.map((c) => [c.id, c])),
      roles: Object.fromEntries(roles.map((r) => [r.id, r.name])), actions, history, lines, steps, receiving, receipts, rlines, invoicing, invoices, ilines, balances, recon };
  }, [id]);

  if (loading && !data) return <Shell crumbs={[["Purchase Orders", "/purchase-orders"], ["Loading"]]}><PageLoading /></Shell>;
  if (error || !data) return <Shell crumbs={[["Purchase Orders", "/purchase-orders"], ["Not found"]]}><ErrorBox msg={error || "PO not found, or you don't have access to it."} /></Shell>;

  const { po, sum, revs, project, vendor, people, codes, roles, actions, history } = data;
  const open = revs.find((r) => ["draft", "under_review", "revision_requested"].includes(r.status));
  const shownNo = revNo ?? (open || revs[0]).revision_no;
  const rev = revs.find((r) => r.revision_no === shownNo) || revs[0];
  const lines = data.lines.filter((l) => l.revision_id === rev.id);
  const steps = data.steps.filter((s) => s.revision_id === rev.id && s.round === rev.approval_round);
  const p = (uid?: string | null) => personName(people[uid || ""] as Profile | undefined) || "Unknown";
  const approverLabel = (s: Step) => s.approver_kind === "project_manager" ? "Project manager" : s.approver_kind === "role" ? roles[s.approver_role_id || ""] || s.approver_role_id : p(s.approver_user_id);

  const run = async () => {
    if (!dialog) return;
    setBusy(true); setErr("");
    try {
      const k = dialog.kind;
      if (k === "approve" || k === "reject" || k === "request_revision") await rpc("decide_po", { p_po: po.id, p_decision: k, p_comment: text.trim() || null });
      else if (k === "submit") await rpc("submit_po", { p_po: po.id });
      else if (k === "issue") {
        await rpc("issue_po", { p_po: po.id });
        docsFn({ action: "po_pdf", po_id: po.id }).catch(() => {}); // store the PDF that goes to the vendor
      }
      else if (k === "void") await rpc("void_po", { p_po: po.id, p_reason: text.trim() });
      else if (k === "close") await rpc("close_po", { p_po: po.id, p_reason: text.trim() });
      else if (k === "revise") {
        await rpc<number>("start_po_revision", { p_po: po.id, p_change_reason: text.trim() });
        toast("Revision started"); nav(`/purchase-orders/${po.id}/edit`); return;
      }
      toast({ approve: "Approved", reject: "Rejected", request_revision: "Sent back for changes", submit: "Submitted for approval", issue: "Marked as issued", void: "PO voided", close: "PO closed" }[k]);
      setDialog(null); setText(""); setRevNo(null); reload();
    } catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  };

  const D: Record<string, { title: string; btn: string; ask?: string; need?: boolean; danger?: boolean; note?: string }> = {
    approve: { title: `Approve ${po.po_number}`, btn: "Approve", ask: "Comment (optional)", note: `You're approving ${revLabel(rev.revision_no)} for ${money(rev.grand_total)}.` },
    reject: { title: `Reject ${po.po_number}`, btn: "Reject", ask: "Reason", need: true, danger: true, note: rev.revision_no > 0 ? "The approved revision stays in force. Only this revision is rejected." : "The PO will be rejected and can't be resubmitted. Its number stays reserved." },
    request_revision: { title: `Ask for changes on ${po.po_number}`, btn: "Send back", ask: "What needs to change", need: true },
    submit: { title: `Submit ${po.po_number}`, btn: "Submit for approval", note: `Total ${money(rev.grand_total)}. The approval levels are set from this amount.` },
    issue: { title: `Issue ${po.po_number}`, btn: "Mark as issued", note: "Use this once the PO has gone to the vendor." },
    revise: { title: `Start a revision of ${po.po_number}`, btn: "Start revision", ask: "Reason for the change", need: true, note: "The approved revision stays the commitment until the new one is approved." },
    void: { title: `Void ${po.po_number}`, btn: "Void PO", ask: "Reason", need: true, danger: true, note: "Voiding removes the PO from commitments. The number is never reused." },
    close: { title: `Close ${po.po_number}`, btn: "Close PO", ask: "Reason", need: true },
  };
  const d = dialog && D[dialog.kind];
  const openDialog = (kind: NonNullable<Dialog>["kind"]) => { setDialog({ kind }); setText(""); setErr(""); };

  return (
    <Shell crumbs={[["Purchase Orders", "/purchase-orders"], [po.po_number]]}>
      <div className="ph">
        <div>
          <h1 className="num">{po.po_number}</h1>
          <p style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}><PoStatus po={sum} /> <span>{vendor.name}</span> · <span>Requested by {p(po.requested_by)}</span> · <Link to={`/projects/${project.id}`}>{project.job_number} {project.name}</Link></p>
        </div>
        <div className="acts no-print">
          {actions.decide && <>
            <button className="btn pri" onClick={() => openDialog("approve")}>Approve</button>
            <button className="btn" onClick={() => openDialog("request_revision")}>Ask for changes</button>
            <button className="btn danger" onClick={() => openDialog("reject")}>Reject</button></>}
          {actions.edit && <Link className="btn" to={`/purchase-orders/${po.id}/edit`}>Edit</Link>}
          {actions.submit && <button className="btn pri" onClick={() => openDialog("submit")}>Submit for approval</button>}
          {actions.issue && <button className="btn pri" onClick={() => openDialog("issue")}>Mark as issued</button>}
          {actions.revise && <button className="btn" onClick={() => openDialog("revise")}>Start revision</button>}
          {actions.close && <button className="btn" onClick={() => openDialog("close")}>Close</button>}
          {actions.void && <button className="btn danger" onClick={() => openDialog("void")}>Void</button>}
          {po.approved_revision_no != null && <button className="btn" onClick={() => openPoPdf(po.id).catch((e) => toast(errText(e)))}>PO PDF</button>}
          <button className="btn ghost" onClick={() => window.print()} title="Print"><Icon n="print" /></button>
        </div>
      </div>

      {po.status === "voided" && <div className="callout red" style={{ marginTop: 0, marginBottom: 16 }}>Voided {fdatetime(po.voided_at)}. {po.void_reason}</div>}
      {po.status === "closed" && <div className="callout blue" style={{ marginTop: 0, marginBottom: 16 }}>Closed {fdatetime(po.closed_at)}. {po.close_reason}</div>}
      {data.recon.length > 0 && <div className="callout amber" style={{ marginTop: 0, marginBottom: 16 }}><div>
        <b style={{ fontWeight: 600 }}>{data.recon.length === 1 ? "1 reconciliation item is open" : `${data.recon.length} reconciliation items are open`}.</b> The PO can't be closed until each one is accepted or the records catch up.
        <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>{data.recon.map((r) => <li key={r.id}>{RECON_KIND[r.kind]}: {r.message}, {money(r.amount)}
          {can("reconcile.resolve") && <> <button className="btn sm ghost" onClick={() => setResolving(r)}>Accept</button></>}</li>)}</ul>
      </div></div>}

      {(() => {
        const fin = can("finance.view") || can("invoice.record"), pay = can("finance.view") || can("payment.record");
        const base = Number(sum.committed_amount) || Number(po.approved_total) || 0;
        const of = (n: unknown) => (base > 0 ? Number(n) / base : null);
        return <>
          <div className="card strip strip6 ledger" style={{ marginBottom: 12 }}>
            <Cell l="Current approved" v={po.approved_revision_no !== null ? money(po.approved_total) : "None yet"} s={po.approved_revision_no !== null ? `${revLabel(po.approved_revision_no)} · original ${money(sum.original_amount)}` : `Original ${money(sum.original_amount)}`} />
            <Cell l="Committed" v={money(sum.committed_amount)} />
            <Cell l="Pending approval" v={money(sum.pending_amount)} />
            <Cell l="Received" v={money(sum.received_amount)} share={of(sum.received_amount)} of="committed" s={`Created ${fdate(po.created_at)} by ${p(po.created_by)}`} />
            <Cell l="Invoiced" v={fin ? money(sum.invoiced_amount) : "Not shown"} share={fin ? of(sum.invoiced_amount) : null} of="committed" s={Number(sum.on_hold_amount) > 0 ? <span style={{ color: "var(--amber)" }}>{money(sum.on_hold_amount)} on hold</span> : undefined} />
            <Cell l="Paid" v={pay ? money(sum.paid_amount) : "Not shown"} share={pay ? of(sum.paid_amount) : null} of="committed" />
          </div>
          <div className="no-print" style={{ marginBottom: 16 }}>
            <Lifecycle history={history} po={po} showMoney={fin && pay}
              amounts={{ received: Number(sum.received_amount), invoiced: Number(sum.invoiced_amount), paid: Number(sum.paid_amount) }} />
          </div>
        </>;
      })()}

      {revs.length > 1 && (
        <div className="tabs no-print">{[...revs].reverse().map((r) => (
          <a key={r.id} href="#" className={r.revision_no === rev.revision_no ? "on" : ""} onClick={(e) => { e.preventDefault(); setRevNo(r.revision_no); }}>
            {revLabel(r.revision_no)} <Badge s={r.status} /></a>))}</div>)}

      <div className="grid g-doc">
        <div className="stack">
          <div className="card doc-card">
            <div className="card-h"><h2><span className="doc-no num">{po.po_number}</span>{revLabel(rev.revision_no)} · {rev.description}</h2><div className="acts"><Badge s={rev.status} /></div></div>
            <div className="card-b">
              {rev.change_reason && <div className="callout amber" style={{ marginTop: 0, marginBottom: 14 }}><b>Reason for change:</b>&nbsp;{rev.change_reason}</div>}
              <dl className="kv">
                <dt>PO date</dt><dd>{fdate(rev.po_date)}</dd>
                <dt>Required by</dt><dd>{fdate(rev.required_date) || "Not set"}</dd>
                <dt>Payment terms</dt><dd>{rev.payment_terms || vendor.payment_terms}</dd>
                <dt>Vendor contact</dt><dd>{[rev.vendor_contact_name, rev.vendor_phone, rev.vendor_email].filter(Boolean).join(" · ") || "Not set"}</dd>
                <dt>Ship to</dt><dd style={{ whiteSpace: "pre-line" }}>{rev.ship_to || "Not set"}</dd>
                {rev.delivery_instructions && <><dt>Delivery</dt><dd style={{ whiteSpace: "pre-line" }}>{rev.delivery_instructions}</dd></>}
                {rev.request_reason && <><dt>Why it's needed</dt><dd style={{ whiteSpace: "pre-line" }}>{rev.request_reason}</dd></>}
              </dl>
            </div>
          </div>
          <div className="card doc-card">
            <div className="card-h"><h2>Line items</h2><div className="acts"><span className="faint num">{lines.length} {lines.length === 1 ? "line" : "lines"}</span></div></div>
            <div className="tw"><table className="t cards">
              <thead><tr><th>#</th><th>Item</th><th>Cost code</th><th className="r">Qty</th><th className="r">Unit price</th><th className="r">Disc %</th><th className="r">Tax %</th><th className="r">Total</th></tr></thead>
              <tbody>{lines.map((l) => (
                <tr key={l.id}>
                  <td data-l="#" className="num">{l.line_no}</td>
                  <td data-l="Item" className="desc" style={{ whiteSpace: "normal", minWidth: 180 }}>{l.item_code && <span className="faint">{l.item_code} · </span>}{l.description}</td>
                  <td data-l="Cost code">{codes[l.cost_code_id]?.code}</td>
                  <td data-l="Qty" className="r num">{Number(l.quantity).toLocaleString("en-US", { maximumFractionDigits: 4 })} {l.unit}</td>
                  <td data-l="Unit price" className="r num">${Number(l.unit_price).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 4 })}</td>
                  <td data-l="Disc %" className="r num">{Number(l.discount_percent) ? Number(l.discount_percent) : ""}</td>
                  <td data-l="Tax %" className="r num">{Number(l.tax_percent) ? Number(l.tax_percent) : ""}</td>
                  <td data-l="Total" className="r num"><b>{money(l.line_total)}</b></td>
                </tr>))}</tbody>
            </table></div>
            <div className="card-b sum" style={{ position: "static", maxWidth: 360, marginLeft: "auto" }}>
              <div className="row"><span>Subtotal</span><span className="num">{money(rev.subtotal)}</span></div>
              {Number(rev.discount_total) > 0 && <div className="row"><span>Discounts</span><span className="num">-{money(rev.discount_total)}</span></div>}
              <div className="row"><span>Tax</span><span className="num">{money(rev.tax_total)}</span></div>
              {Number(rev.freight) > 0 && <div className="row"><span>Freight ({codes[rev.freight_cost_code_id || ""]?.code || "no code"})</span><span className="num">{money(rev.freight)}</span></div>}
              {Number(rev.additional_charges) > 0 && <div className="row"><span>{rev.additional_charges_note || "Additional charges"} ({codes[rev.additional_cost_code_id || ""]?.code || "no code"})</span><span className="num">{money(rev.additional_charges)}</span></div>}
              <div className="row tot"><span>Total</span><span className="num">{money(rev.grand_total)}</span></div>
            </div>
          </div>
          <ReceivingCard po={po} rows={data.receiving} receipts={data.receipts} lines={data.rlines} people={people}
            canReceive={Boolean(actions.receive)} canReturn={Boolean(actions.return)} startOpen={sp.get("receive") ? "receipt" : null} onChanged={reload} />
          {(() => { const appr = revs.find((r) => r.status === "approved"); return appr && (
            <InvoicesCard po={{ id: po.id, po_number: po.po_number, approved_total: po.approved_total, freight: appr.freight,
              additional_charges: appr.additional_charges, payment_terms: vendor.payment_terms }} rows={data.invoicing} invoices={data.invoices}
              lines={data.ilines} balances={data.balances} people={people} canInvoice={Boolean(actions.invoice)} canCredit={Boolean(actions.credit)}
              canResolve={Boolean(actions.resolve)} onChanged={reload} />); })()}
          {(() => {
            const targets: Target[] = [{ entity_type: "purchase_order", entity_id: po.id, label: `${po.po_number} (the PO)` },
              ...data.receipts.map((g) => ({ entity_type: "goods_receipt" as const, entity_id: g.id, label: `${g.grn_number} (${g.kind === "return" ? "return" : "receipt"})` })),
              ...data.invoices.map((i) => ({ entity_type: "vendor_invoice" as const, entity_id: i.id, label: `${i.number} (${i.kind === "credit_note" ? "credit note" : "invoice"})` }))];
            return <div className="no-print"><DocumentsCard filter={{ po_id: po.id }} targets={targets} people={people} reloadKey={data}
              labels={Object.fromEntries(targets.map((t) => [t.entity_id, t.entity_type === "purchase_order" ? (po.po_number) : t.label.split(" ")[0]]))}
              note={po.approved_revision_no != null ? "The PO PDF for each approved revision is stored here the first time it is opened or when the PO is issued. It can't be changed or removed." : undefined} /></div>;
          })()}
        </div>
        <div className="stack no-print">
          <PoBudgetCard poId={po.id} reloadKey={data} />
          <div className="card approvals">
            <div className="card-h"><h2>Approvals{rev.approval_round > 1 ? ` · round ${rev.approval_round}` : ""}</h2></div>
            {steps.length === 0 ? <div className="empty">{rev.status === "draft" ? "Levels are set when the PO is submitted." : "No approval steps."}</div> : (
              <ul className="list">{steps.map((s) => (
                <li key={s.id} style={{ alignItems: "flex-start" }}>
                  <span className="li-n" style={{ marginTop: 0 }}>L{s.level}</span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="t1">{approverLabel(s)}</div>
                    {s.decided_by && <div className="t2">{p(s.decided_by)} · {fdatetime(s.decided_at)}</div>}
                    {s.comment && <div className="t2" style={{ whiteSpace: "pre-line" }}>"{s.comment}"</div>}
                    {s.note && <div className="t2">{s.note}</div>}
                  </div>
                  <Badge s={s.status} />
                </li>))}</ul>)}
          </div>
          <div className="card">
            <div className="card-h"><h2>History</h2></div>
            <div className="card-b">
              {history.length === 0 ? <div className="faint">No history yet.</div> : (
                <ul className="timeline">{[...history].reverse().map((h, i) => (
                  <li key={i}><div><b>{h.summary || h.action}</b></div>
                    <div className="faint">{h.actor_name || "System"} · {fdatetime(h.created_at)}</div>
                    {typeof h.details?.comment === "string" && h.details.comment && <div className="muted">"{h.details.comment}"</div>}
                  </li>))}</ul>)}
            </div>
          </div>
        </div>
      </div>

      {d && (
        <Modal title={d.title} onClose={() => setDialog(null)}
          footer={<><button className="btn" onClick={() => setDialog(null)}>Cancel</button>
            <button className={`btn ${d.danger ? "danger" : "pri"}`} disabled={busy || (d.need && !text.trim())} onClick={run}>{busy ? "Working" : d.btn}</button></>}>
          {d.note && <p className="muted" style={{ marginTop: 0 }}>{d.note}</p>}
          {d.ask && <Field label={d.ask} req={d.need}><textarea className="inp" value={text} maxLength={2000} onChange={(e) => setText(e.target.value)} autoFocus /></Field>}
          {err && <div className="err" role="alert" style={{ marginTop: 12 }}>{err}</div>}
        </Modal>)}
      {resolving && <ResolveModal item={{ ...resolving, purchase_orders: { po_number: po.po_number } }} onClose={() => setResolving(null)}
        onDone={() => { setResolving(null); reload(); }} />}
    </Shell>
  );
}
