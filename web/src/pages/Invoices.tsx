import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Shell } from "../components/Shell";
import { invoiceBadge, PaidNote, type Balance, type Invoice } from "../components/Invoices";
import { Empty, ErrorBox, Icon, Kpi, Loading } from "../components/ui";
import { db, q, useLoad } from "../lib/data";
import { fdate, today } from "../lib/format";
import { centsOf, fmtCents, money } from "../lib/money";

type Row = Invoice & { purchase_orders: { po_number: string } | null; vendors: { name: string } | null;
  projects: { job_number: string } | null };

const FILTERS: [string, string][] = [["on_hold", "On hold"], ["approved", "Approved"], ["closed", "Rejected"], ["all", "All"]];

export function InvoicesPage() {
  const [filter, setFilter] = useState("on_hold");
  const [text, setText] = useState("");
  const { data: loaded, error, loading, reload } = useLoad(async () => {
    const [rows, balances] = await Promise.all([
      q<Row[]>(db.from("vendor_invoices").select("*, purchase_orders(po_number), vendors(name), projects(job_number)")
        .order("created_at", { ascending: false }).limit(500)),
      q<Balance[]>(db.from("invoice_balances").select("*")),
    ]);
    return { rows, bal: Object.fromEntries(balances.map((b) => [b.invoice_id, b])) as Record<string, Balance> };
  }, []);
  const data = loaded?.rows;
  const bal = loaded?.bal || {};
  const all = data || [];
  const t = text.trim().toLowerCase();
  const rows = useMemo(() => all.filter((i) => (filter === "all" || (filter === "closed" ? ["rejected", "voided"].includes(i.status) : i.status === filter))
    && (!t || [i.number, i.vendor_ref, i.vendors?.name, i.purchase_orders?.po_number, i.projects?.job_number].some((x) => (x || "").toLowerCase().includes(t)))), [all, filter, t]);

  const held = all.filter((i) => i.status === "on_hold");
  const approved = all.filter((i) => i.status === "approved" && i.kind === "invoice");
  const credits = all.filter((i) => i.status === "approved" && i.kind === "credit_note");
  const sumOf = (xs: Invoice[], k: "total") => xs.reduce((a, i) => a + centsOf(i[k]), 0n);
  const open = (xs: Invoice[], k: "open_payable" | "open_retainage" | "credit_open") => xs.reduce((a, i) => a + centsOf(bal[i.id]?.[k]), 0n);
  const overdue = approved.filter((i) => i.due_date < today() && Number(bal[i.id]?.open_payable) > 0);

  return (
    <Shell crumbs={[["Invoices"]]}>
      <div className="ph"><div><h1>Invoices</h1><p>Vendor invoices and credit notes. Record them from the PO. Each one is matched to the PO and what was received.</p></div></div>
      {loading && !data ? <Loading /> : error ? <ErrorBox msg={error} retry={reload} /> : <>
        <div className="grid g4" style={{ marginBottom: 16 }}>
          <Kpi l="On hold" v={fmtCents(sumOf(held, "total"), false)} s={`${held.length} to review`} color="var(--amber)" />
          <Kpi l="Open to pay" v={fmtCents(open(approved, "open_payable") - open(credits, "credit_open"), false)} s={`${approved.filter((i) => Number(bal[i.id]?.open_payable) > 0).length} approved invoices, less open credits`} color="var(--accent)" />
          <Kpi l="Past due" v={fmtCents(open(overdue, "open_payable"), false)} s={`${overdue.length} past the due date`} color="var(--red)" />
          <Kpi l="Retainage held" v={fmtCents(open(approved, "open_retainage"), false)} s="Released with a payment" color="#6b7280" />
        </div>
        <div className="card">
          <div className="toolbar">
            <div className="seg">{FILTERS.map(([k, l]) => <button key={k} className={filter === k ? "on" : ""} onClick={() => setFilter(k)}>{l}</button>)}</div>
            <div className="search2"><Icon n="search" /><input placeholder="Invoice, vendor, PO, job" aria-label="Filter invoices" value={text} onChange={(e) => setText(e.target.value)} /></div>
          </div>
          {rows.length === 0 ? <Empty>{all.length ? "No invoices match." : "No invoices yet. Record one from an approved PO."}</Empty> : (
            <div className="tw"><table className="t cards">
              <thead><tr><th>Number</th><th>Vendor</th><th>PO</th><th>Dated</th><th>Due</th><th className="r">Total</th><th className="r">Payable</th><th>Status</th></tr></thead>
              <tbody>{rows.map((i) => {
                const late = i.status === "approved" && i.kind === "invoice" && i.due_date < today() && Number(bal[i.id]?.open_payable) > 0;
                return (
                  <tr key={i.id} data-s={late ? "late" : i.status}>
                    <td data-l="Number"><Link className="idlink" to={`/purchase-orders/${i.po_id}`}>{i.number}</Link>
                      <div className="faint" style={{ fontSize: 12 }}>{i.kind === "credit_note" ? "Credit note" : "Invoice"} {i.vendor_ref}</div></td>
                    <td data-l="Vendor" className="desc">{i.vendors?.name}
                      {i.status === "on_hold" && i.exceptions[0] && <div style={{ fontSize: 12, color: "#7a1a12" }}>{i.exceptions[0].message}{i.exceptions.length > 1 ? ` (+${i.exceptions.length - 1} more)` : ""}</div>}</td>
                    <td data-l="PO" className="num">{i.purchase_orders?.po_number}<div className="faint" style={{ fontSize: 12 }}>{i.projects?.job_number}</div></td>
                    <td data-l="Dated">{fdate(i.invoice_date)}</td>
                    <td data-l="Due" style={late ? { color: "var(--red)", fontWeight: 600 } : undefined}>{i.kind === "invoice" ? fdate(i.due_date) : ""}</td>
                    <td data-l="Total" className="r num">{i.kind === "credit_note" ? "-" : ""}{money(i.total)}</td>
                    <td data-l="Payable" className="r num">{i.kind === "invoice" ? money(i.payable_amount) : ""}</td>
                    <td data-l="Status">{invoiceBadge(i)} <PaidNote i={i} b={bal[i.id]} /></td>
                  </tr>);
              })}</tbody>
            </table></div>)}
        </div>
      </>}
    </Shell>
  );
}
