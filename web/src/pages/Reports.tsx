import { Fragment, useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Shell } from "../components/Shell";
import { LineChart } from "../components/LineChart";
import { Badge, Empty, ErrorBox, Kpi, Loading, useToast } from "../components/ui";
import { useAuth } from "../lib/auth";
import { db, q, useLoad } from "../lib/data";
import { fdate, today } from "../lib/format";
import { centsOf, fmtCents } from "../lib/money";
import { errText, rpc } from "../lib/supabase";

type Row = Record<string, unknown>;
type Col = { k: string; l: string; t?: "money" | "pct" | "date" | "int" | "text" | "status"; total?: boolean;
  link?: (r: Row) => string; sub?: (r: Row) => ReactNode; csv?: boolean };
type ReportKey = "projects" | "vendors" | "cost_codes" | "po_register" | "ap_aging" | "payments" | "monthly";
type Filters = { project: string; vendor: string; status: string; from: string; to: string };

const METHOD: Record<string, string> = { check: "Check", ach: "ACH", wire: "Wire", card: "Card", other: "Other" };
const BUCKETS: [string, string][] = [["current", "Not yet due"], ["1_30", "1 to 30 days"], ["31_60", "31 to 60"], ["61_90", "61 to 90"], ["90_plus", "Over 90"]];

const REPORTS: { k: ReportKey; l: string; about: string; uses: (keyof Filters)[] }[] = [
  { k: "projects", l: "Projects", about: "Each project's contract, budget and the four figures. Balance is invoiced less paid.", uses: [] },
  { k: "vendors", l: "Vendors", about: "What each vendor has been committed, has delivered, has billed and has been paid.", uses: ["project"] },
  { k: "cost_codes", l: "Cost codes", about: "Budget against spending by cost code. Spending on a project with no budget is shown on its own, and doesn't count against the budget left.", uses: ["project"] },
  { k: "po_register", l: "PO register", about: "Every PO with its four figures. Dates filter on the PO date.", uses: ["project", "vendor", "status", "from", "to"] },
  { k: "ap_aging", l: "Payables aging", about: "What is still owed on each invoice, by days past its due date, as of today. Invoices on hold are included and marked.", uses: [] },
  { k: "payments", l: "Payments", about: "Payments by date. Applied is the part that went to invoices on projects you can see.", uses: ["vendor", "from", "to"] },
  { k: "monthly", l: "Monthly", about: "How each figure grew, month by month. Commitment moves when a PO or revision is approved, and drops if an approved PO is voided.", uses: ["project", "from", "to"] },
];

const COLS: Record<Exclude<ReportKey, "monthly" | "ap_aging">, Col[]> = {
  projects: [
    { k: "job_number", l: "Project", link: (r) => `/projects/${r.project_id}`, sub: (r) => String(r.name) },
    { k: "name", l: "Name", csv: true },
    { k: "contract_value", l: "Contract", t: "money", total: true },
    { k: "budget_amount", l: "Budget", t: "money", total: true, sub: (r) => r.budget_amount != null && !r.budget_locked ? "Draft" : null },
    { k: "committed_amount", l: "Committed", t: "money", total: true },
    { k: "pending_amount", l: "Pending", t: "money", total: true },
    { k: "received_amount", l: "Received", t: "money", total: true },
    { k: "invoiced_amount", l: "Invoiced", t: "money", total: true },
    { k: "paid_amount", l: "Paid", t: "money", total: true },
    { k: "balance_amount", l: "Balance", t: "money", total: true },
    { k: "retainage_held", l: "Retainage held", t: "money", total: true },
    { k: "budget_remaining", l: "Budget left", t: "money", total: true },
    { k: "contract_uncommitted", l: "Contract not committed", t: "money", total: true },
  ],
  vendors: [
    { k: "vendor_name", l: "Vendor", link: (r) => `/vendors/${r.vendor_id}`, sub: (r) => String(r.vendor_code) },
    { k: "vendor_code", l: "Code", csv: true },
    { k: "po_count", l: "POs", t: "int", total: true },
    { k: "committed_amount", l: "Committed", t: "money", total: true },
    { k: "received_amount", l: "Received", t: "money", total: true },
    { k: "invoiced_amount", l: "Invoiced", t: "money", total: true },
    { k: "on_hold_amount", l: "On hold", t: "money", total: true },
    { k: "paid_amount", l: "Paid", t: "money", total: true },
    { k: "balance_amount", l: "Balance", t: "money", total: true },
    { k: "open_retainage", l: "Retainage held", t: "money", total: true },
    { k: "credit_open", l: "Open credits", t: "money", total: true },
  ],
  cost_codes: [
    { k: "code", l: "Code", sub: (r) => String(r.name) },
    { k: "name", l: "Name", csv: true },
    { k: "budget_amount", l: "Budget", t: "money", total: true },
    { k: "committed_amount", l: "Committed", t: "money", total: true },
    { k: "pending_amount", l: "Pending", t: "money", total: true },
    { k: "received_amount", l: "Received", t: "money", total: true },
    { k: "invoiced_amount", l: "Invoiced", t: "money", total: true },
    { k: "unbudgeted_committed", l: "On projects with no budget", t: "money", total: true },
    { k: "remaining_amount", l: "Budget left", t: "money", total: true },
    { k: "used_percent", l: "Used", t: "pct" },
  ],
  po_register: [
    { k: "po_number", l: "PO", link: (r) => `/purchase-orders/${r.po_id}`, sub: (r) => String(r.description || "") },
    { k: "description", l: "Description", csv: true },
    { k: "job_number", l: "Project" },
    { k: "vendor_name", l: "Vendor" },
    { k: "status", l: "Status", t: "status" },
    { k: "po_date", l: "PO date", t: "date" },
    { k: "issued_on", l: "Issued", t: "date" },
    { k: "requested_by", l: "Requested by", csv: true },
    { k: "committed_amount", l: "Committed", t: "money", total: true },
    { k: "pending_amount", l: "Pending", t: "money", total: true, csv: true },
    { k: "received_amount", l: "Received", t: "money", total: true },
    { k: "invoiced_amount", l: "Invoiced", t: "money", total: true },
    { k: "paid_amount", l: "Paid", t: "money", total: true },
    { k: "balance_amount", l: "Balance", t: "money", total: true },
  ],
  payments: [
    { k: "number", l: "Payment", sub: (r) => String(r.documents || "") },
    { k: "paid_on", l: "Paid on", t: "date" },
    { k: "vendor_name", l: "Vendor", link: (r) => `/vendors/${r.vendor_id}` },
    { k: "method", l: "Method", sub: (r) => String(r.reference || "") },
    { k: "reference", l: "Reference", csv: true },
    { k: "status", l: "Status", t: "status" },
    { k: "amount", l: "Amount", t: "money" },
    { k: "applied_visible", l: "Applied", t: "money", total: true },
    { k: "documents", l: "Invoices and credits", csv: true },
  ],
};
const AGING_COLS: Col[] = [
  { k: "number", l: "Document" }, { k: "kind", l: "Kind" }, { k: "vendor_ref", l: "Vendor's number" }, { k: "vendor_name", l: "Vendor" },
  { k: "po_number", l: "PO" }, { k: "job_number", l: "Project" }, { k: "invoice_date", l: "Dated", t: "date" }, { k: "due_date", l: "Due", t: "date" },
  { k: "days_past_due", l: "Days past due", t: "int" }, { k: "bucket", l: "Bucket" }, { k: "on_hold", l: "On hold" },
  { k: "open_payable", l: "Open", t: "money" }, { k: "open_retainage", l: "Retainage", t: "money" }, { k: "credit_open", l: "Credit", t: "money" },
];
const MONTH_COLS: Col[] = [
  { k: "month", l: "Month", t: "date" },
  { k: "committed_change", l: "Committed in month", t: "money" }, { k: "received_change", l: "Received in month", t: "money" },
  { k: "invoiced_change", l: "Invoiced in month", t: "money" }, { k: "paid_change", l: "Paid in month", t: "money" },
  { k: "committed_to_date", l: "Committed to date", t: "money" }, { k: "received_to_date", l: "Received to date", t: "money" },
  { k: "invoiced_to_date", l: "Invoiced to date", t: "money" }, { k: "paid_to_date", l: "Paid to date", t: "money" },
];
// Categorical slots 1 to 4 of the validated chart palette.
const SERIES = [["committed_to_date", "Committed", "#257de0"], ["received_to_date", "Received", "#f47230"],
  ["invoiced_to_date", "Invoiced", "#00b894"], ["paid_to_date", "Paid", "#f2a600"]] as const;

const MOVES = ["committed_change", "received_change", "invoiced_change", "paid_change"] as const;
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const monthLabel = (d: string) => `${MON[+d.slice(5, 7) - 1]} ${d.slice(2, 4)}`;
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
function preset(p: string): [string, string] {
  const t = new Date(today() + "T12:00:00");
  const first = (y: number, m: number) => iso(new Date(y, m, 1));
  if (p === "month") return [first(t.getFullYear(), t.getMonth()), today()];
  if (p === "3m") return [first(t.getFullYear(), t.getMonth() - 2), today()];
  if (p === "year") return [first(t.getFullYear(), 0), today()];
  return [first(t.getFullYear(), t.getMonth() - 11), today()];
}

function cell(r: Row, c: Col): ReactNode {
  const v = r[c.k];
  if (v == null || v === "") return c.t === "money" || c.t === "pct" ? <span className="faint">-</span> : "";
  if (c.t === "money") return <span style={centsOf(v as number) < 0n ? { color: "var(--red)" } : undefined}>{fmtCents(centsOf(v as number))}</span>;
  if (c.t === "pct") return `${Number(v).toLocaleString("en-US", { maximumFractionDigits: 1 })}%`;
  if (c.t === "date") return fdate(String(v));
  if (c.t === "int") return Number(v).toLocaleString("en-US");
  if (c.t === "status") return <Badge s={String(v)} text={v === "posted" ? "Posted" : undefined} />;
  if (c.k === "method") return METHOD[String(v)] || String(v);
  return String(v);
}

// CSV: numbers as plain decimals, text quoted, and text that a spreadsheet would run as a formula is defused.
function csvOf(rows: Row[], cols: Col[]) {
  const esc = (v: unknown, c: Col) => {
    if (v == null) return "";
    if (c.t === "money" || c.t === "pct" || c.t === "int") return String(v);
    let s = c.k === "method" ? METHOD[String(v)] || String(v) : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return `"${s.replace(/"/g, '""')}"`;
  };
  return [cols.map((c) => `"${c.l}"`).join(","), ...rows.map((r) => cols.map((c) => esc(r[c.k], c)).join(","))].join("\r\n");
}

function Table({ rows, cols, empty }: { rows: Row[]; cols: Col[]; empty: string }) {
  const shown = cols.filter((c) => !c.csv);
  if (rows.length === 0) return <Empty>{empty}</Empty>;
  const hasTotal = shown.some((c) => c.total);
  return (
    <div className="tw"><table className="t cards rpt">
      <thead><tr>{shown.map((c) => <th key={c.k} className={c.t === "money" || c.t === "pct" || c.t === "int" ? "r" : undefined}>{c.l}</th>)}</tr></thead>
      <tbody>{rows.map((r, i) => (
        <tr key={i}>{shown.map((c) => {
          const v = cell(r, c); const sub = c.sub?.(r);
          return <td key={c.k} data-l={c.l} className={c.t === "money" || c.t === "pct" || c.t === "int" ? "r num" : c.link ? "desc" : undefined}>
            {c.link ? <Link className="idlink" to={c.link(r)}>{v}</Link> : v}
            {sub && <div className="faint" style={{ fontSize: 12 }}>{sub}</div>}</td>;
        })}</tr>))}</tbody>
      {hasTotal && <tfoot><tr>{shown.map((c, k) => <td key={c.k} data-l={c.l} className={c.total ? "r num" : undefined}>
        {k === 0 ? `Total (${rows.length})` : c.total ? (c.t === "int" ? rows.reduce((a, r) => a + Number(r[c.k] || 0), 0).toLocaleString("en-US")
          : rows.every((r) => r[c.k] == null) ? <span className="faint">-</span>
          : fmtCents(rows.reduce((a, r) => a + centsOf(r[c.k] as number), 0n))) : ""}</td>)}</tr></tfoot>}
    </table></div>
  );
}

export function ReportsPage() {
  const { can } = useAuth();
  const toast = useToast();
  const [sp, setSp] = useSearchParams();
  const r = (REPORTS.find((x) => x.k === sp.get("r"))?.k || "projects") as ReportKey;
  const meta = REPORTS.find((x) => x.k === r)!;
  const defRange = r === "monthly" ? preset("12m") : r === "payments" ? preset("year") : ["", ""];
  const f: Filters = { project: sp.get("project") || "", vendor: sp.get("vendor") || "", status: sp.get("status") || "",
    from: sp.get("from") ?? defRange[0], to: sp.get("to") ?? defRange[1] };
  const setF = (patch: Partial<Filters> & { r?: string }) => {
    const next = new URLSearchParams(sp);
    for (const [k, v] of Object.entries(patch)) { if (v === "" && !(k === "from" || k === "to")) next.delete(k); else next.set(k, v as string); }
    setSp(next, { replace: true });
  };
  const [aging, setAging] = useState<"vendor" | "detail">("vendor");
  const [exporting, setExporting] = useState(false);

  const lists = useLoad(async () => {
    const [projects, vendors] = await Promise.all([
      q<{ id: string; job_number: string; name: string }[]>(db.from("projects").select("id,job_number,name").order("job_number")),
      q<{ id: string; name: string }[]>(db.from("vendors").select("id,name").order("name")),
    ]);
    return { projects, vendors };
  }, []);
  const args = (): Record<string, unknown> => {
    const u = meta.uses;
    const a: Record<string, unknown> = {};
    if (u.includes("project")) a.p_project = f.project || null;
    if (u.includes("vendor")) a.p_vendor = f.vendor || null;
    if (u.includes("status")) a.p_status = f.status || null;
    if (u.includes("from")) a.p_from = f.from || null;
    if (u.includes("to")) a.p_to = f.to || null;
    return a;
  };
  const key = JSON.stringify([r, args()]);
  const { data, error, loading, reload } = useLoad(async () => ({ r, rows: await rpc<Row[]>(`report_${r}`, args()) }), [key]);
  // Rows from the report shown before keep their place while a filter reloads, never across reports.
  const fresh = data && data.r === r ? data : null;
  const rows = fresh?.rows || [];

  const exportCsv = async () => {
    const cols = r === "monthly" ? MONTH_COLS : r === "ap_aging" ? AGING_COLS : COLS[r];
    setExporting(true);
    try {
      await rpc("log_report_export", { p_report: r, p_filters: args(), p_rows: rows.length });
      const blob = new Blob(["\ufeff" + csvOf(rows, cols)], { type: "text/csv;charset=utf-8" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob); a.download = `mca-${r.replace("_", "-")}-${today()}.csv`;
      document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    } catch (e) { toast(errText(e)); } finally { setExporting(false); }
  };

  if (!can("finance.view")) return <Shell crumbs={[["Reports"]]}><ErrorBox msg="Reports need financial visibility. Ask an administrator." /></Shell>;

  return (
    <Shell crumbs={[["Reports"]]}>
      <div className="ph"><div><h1>Reports</h1><p>Projects where you can see the money. Every figure comes from the POs, receipts, invoices and payments it links to.</p></div></div>
      <div className="tabs">{REPORTS.map((x) => <a key={x.k} href={`?r=${x.k}`} className={x.k === r ? "on" : ""}
        onClick={(e) => { e.preventDefault(); setSp({ r: x.k }); }}>{x.l}</a>)}</div>

      <div className="rpt-filters">
        {meta.uses.includes("project") && <select className="sel" aria-label="Project" value={f.project} onChange={(e) => setF({ project: e.target.value })}>
          <option value="">All projects</option>{lists.data?.projects.map((p) => <option key={p.id} value={p.id}>{p.job_number} {p.name}</option>)}</select>}
        {meta.uses.includes("vendor") && <select className="sel" aria-label="Vendor" value={f.vendor} onChange={(e) => setF({ vendor: e.target.value })}>
          <option value="">All vendors</option>{lists.data?.vendors.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</select>}
        {meta.uses.includes("status") && <select className="sel" aria-label="Status" value={f.status} onChange={(e) => setF({ status: e.target.value })}>
          <option value="">Any status</option><option value="open">Open (approved to received)</option>
          {["draft", "under_review", "approved", "issued", "partially_received", "received", "closed", "rejected", "voided"].map((s) =>
            <option key={s} value={s}>{s.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase())}</option>)}</select>}
        {meta.uses.includes("from") && <>
          <select className="sel" aria-label="Date range" value="" onChange={(e) => { if (e.target.value) { const [a, b] = preset(e.target.value); setF({ from: a, to: b }); } }}>
            <option value="">Date range</option><option value="month">This month</option><option value="3m">Last 3 months</option>
            <option value="year">This year</option><option value="12m">Last 12 months</option></select>
          <input className="inp" type="date" aria-label="From" value={f.from} onChange={(e) => setF({ from: e.target.value })} />
          <span className="faint">to</span>
          <input className="inp" type="date" aria-label="To" value={f.to} onChange={(e) => setF({ to: e.target.value })} />
          {r !== "monthly" && (f.from || f.to) && <button className="btn sm ghost" onClick={() => setF({ from: "", to: "" })}>Any date</button>}
        </>}
        <div style={{ marginLeft: "auto" }} />
        {can("report.export") && <button className="btn" disabled={exporting || rows.length === 0} onClick={exportCsv}>{exporting ? "Exporting" : "Export CSV"}</button>}
      </div>
      <p className="faint" style={{ fontSize: 12.5, margin: "0 0 12px" }}>{meta.about}</p>

      {error ? <ErrorBox msg={error} retry={reload} /> : !fresh ? <Loading /> :
        <div style={{ opacity: loading ? 0.55 : 1, transition: "opacity .15s" }}>
          {r === "ap_aging" ? <Aging rows={rows} view={aging} setView={setAging} />
            : r === "monthly" ? <Monthly rows={rows} />
            : <div className="card"><Table rows={rows} cols={COLS[r]} empty="Nothing to show for these filters." /></div>}
        </div>}
    </Shell>
  );
}

function Aging({ rows, view, setView }: { rows: Row[]; view: "vendor" | "detail"; setView: (v: "vendor" | "detail") => void }) {
  const sum = (xs: Row[], k: string) => xs.reduce((a, x) => a + centsOf(x[k] as number), 0n);
  const inv = rows.filter((x) => x.kind === "invoice");
  const byBucket = (b: string, xs = inv) => sum(xs.filter((x) => x.bucket === b), "open_payable");
  const vendors = [...new Map(rows.map((x) => [x.vendor_id as string, x.vendor_name as string])).entries()];
  const late = inv.filter((x) => x.bucket !== "current");
  return <>
    <div className="grid g4" style={{ marginBottom: 16 }}>
      <Kpi l="Owed on invoices" v={fmtCents(sum(inv, "open_payable"), false)} s={`${inv.length} invoices, ${inv.filter((x) => x.on_hold).length} on hold`} color="var(--accent)" />
      <Kpi l="Past due" v={fmtCents(sum(late, "open_payable"), false)} s={`${late.length} past their due date`} color="var(--red)" />
      <Kpi l="Retainage held" v={fmtCents(sum(inv, "open_retainage"), false)} s="Not yet released" color="#6b7280" />
      <Kpi l="Open credits" v={fmtCents(sum(rows, "credit_open"), false)} s="Credit notes not yet used" color="var(--green)" />
    </div>
    <div className="card">
      <div className="card-h"><h2>Open payables</h2>
        <div className="seg"><button className={view === "vendor" ? "on" : ""} onClick={() => setView("vendor")}>By vendor</button>
          <button className={view === "detail" ? "on" : ""} onClick={() => setView("detail")}>Every document</button></div></div>
      {rows.length === 0 ? <Empty>Nothing is owed.</Empty> : view === "vendor" ? (
        <div className="tw"><table className="t cards rpt">
          <thead><tr><th>Vendor</th>{BUCKETS.map(([, l]) => <th key={l} className="r">{l}</th>)}<th className="r">Total owed</th><th className="r">Retainage</th><th className="r">Credits</th></tr></thead>
          <tbody>{vendors.map(([id, name]) => {
            const xs = inv.filter((x) => x.vendor_id === id), all = rows.filter((x) => x.vendor_id === id);
            return <tr key={id}><td data-l="Vendor" className="desc"><Link className="idlink" to={`/vendors/${id}`}>{name}</Link></td>
              {BUCKETS.map(([b, l]) => <td key={b} data-l={l} className="r num">{byBucket(b, xs) ? fmtCents(byBucket(b, xs)) : <span className="faint">-</span>}</td>)}
              <td data-l="Total owed" className="r num"><b style={{ fontWeight: 600 }}>{fmtCents(sum(xs, "open_payable"))}</b></td>
              <td data-l="Retainage" className="r num">{fmtCents(sum(xs, "open_retainage"))}</td>
              <td data-l="Credits" className="r num">{fmtCents(sum(all, "credit_open"))}</td></tr>;
          })}</tbody>
          <tfoot><tr><td>Total</td>{BUCKETS.map(([b, l]) => <td key={b} data-l={l} className="r num">{fmtCents(byBucket(b))}</td>)}
            <td data-l="Total owed" className="r num">{fmtCents(sum(inv, "open_payable"))}</td><td data-l="Retainage" className="r num">{fmtCents(sum(inv, "open_retainage"))}</td>
            <td data-l="Credits" className="r num">{fmtCents(sum(rows, "credit_open"))}</td></tr></tfoot>
        </table></div>
      ) : (
        <div className="tw"><table className="t cards rpt">
          <thead><tr><th>Document</th><th>Vendor</th><th>Due</th><th className="r">Days past due</th><th className="r">Open</th><th className="r">Retainage</th></tr></thead>
          <tbody>{rows.map((x) => <tr key={x.invoice_id as string}>
            <td data-l="Document"><Link className="idlink" to={`/purchase-orders/${x.po_id}`}>{String(x.number)}</Link>
              <div className="faint" style={{ fontSize: 12 }}>{x.kind === "credit_note" ? "Credit note" : "Invoice"} {String(x.vendor_ref)} · {String(x.job_number)}{x.on_hold ? " · on hold" : ""}</div></td>
            <td data-l="Vendor" className="desc">{String(x.vendor_name)}</td>
            <td data-l="Due">{x.kind === "invoice" ? fdate(String(x.due_date)) : ""}</td>
            <td data-l="Days past due" className="r num" style={Number(x.days_past_due) > 0 ? { color: "var(--red)" } : undefined}>{x.kind === "invoice" ? String(x.days_past_due) : ""}</td>
            <td data-l="Open" className="r num">{x.kind === "credit_note" ? `-${fmtCents(centsOf(x.credit_open as number))}` : fmtCents(centsOf(x.open_payable as number))}</td>
            <td data-l="Retainage" className="r num">{x.kind === "invoice" ? fmtCents(centsOf(x.open_retainage as number)) : ""}</td>
          </tr>)}</tbody>
        </table></div>)}
    </div>
  </>;
}

function Monthly({ rows }: { rows: Row[] }) {
  const labels = rows.map((x) => monthLabel(String(x.month)));
  const series = SERIES.map(([k, l, c]) => ({ key: k, label: l, color: c, values: rows.map((x) => Number(x[k] || 0)) }));
  const last = rows[rows.length - 1];
  return <>
    {last && <div className="grid g4" style={{ marginBottom: 16 }}>
      {SERIES.map(([k, l, c]) => <Kpi key={k} l={`${l} to date`} v={fmtCents(centsOf(last[k] as number), false)} color={c} />)}
    </div>}
    <div className="card" style={{ marginBottom: 16 }}>
      <div className="card-h"><h2>Committed, received, invoiced and paid to date</h2></div>
      <div className="card-b">{rows.length === 0 ? <Empty>Pick a date range.</Empty> : <LineChart labels={labels} series={series} title="Committed, received, invoiced and paid to date by month" />}</div>
    </div>
    <div className="card"><div className="card-h"><h2>By month</h2><span className="faint" style={{ fontSize: 12.5 }}>Months where nothing moved are left out</span></div>
      <div className="tw"><table className="t cards rpt">
        <thead><tr><th>Month</th>{SERIES.map(([, l]) => <Fragment key={l}><th className="r">{l} in month</th></Fragment>)}{SERIES.map(([, l]) => <th key={l} className="r">{l} to date</th>)}</tr></thead>
        <tbody>{[...rows].reverse().filter((x) => MOVES.some((k) => Number(x[k]))).map((x) => <tr key={String(x.month)}>
          <td data-l="Month">{labels[rows.indexOf(x)]}</td>
          {MOVES.map((k, i) =>
            <td key={k} data-l={`${SERIES[i][1]} in month`} className="r num">{Number(x[k]) ? fmtCents(centsOf(x[k] as number)) : <span className="faint">-</span>}</td>)}
          {SERIES.map(([k, l]) => <td key={k} data-l={`${l} to date`} className="r num">{fmtCents(centsOf(x[k] as number))}</td>)}
        </tr>)}</tbody>
      </table></div></div>
  </>;
}
