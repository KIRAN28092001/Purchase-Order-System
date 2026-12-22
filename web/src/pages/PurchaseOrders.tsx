import { useMemo } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Shell } from "../components/Shell";
import { POTable } from "../components/POTable";
import { ErrorBox, Icon, Loading } from "../components/ui";
import { useAuth } from "../lib/auth";
import { db, q, useLoad, type PoSummary } from "../lib/data";
import { centsOf, fmtCents } from "../lib/money";

const GROUPS: [string, string, (p: PoSummary) => boolean][] = [
  ["all", "All", (p) => p.status !== "voided"],
  ["draft", "Drafts", (p) => p.status === "draft" || p.open_revision_status === "draft"],
  ["review", "In review", (p) => p.status === "under_review" || p.open_revision_status === "under_review"],
  ["changes", "Changes asked", (p) => p.status === "revision_requested" || p.open_revision_status === "revision_requested"],
  ["open", "Open", (p) => ["approved", "issued", "partially_received"].includes(p.status)],
  ["closed", "Closed", (p) => ["received", "closed"].includes(p.status)],
  ["voided", "Voided", (p) => p.status === "voided" || p.status === "rejected"],
];

export function POListPage() {
  const { can } = useAuth();
  const [sp, setSp] = useSearchParams();
  const group = sp.get("g") || "all";
  const text = sp.get("q") || "";
  const job = sp.get("job") || "";
  const setParam = (k: string, v: string) => { const n = new URLSearchParams(sp); if (v) n.set(k, v); else n.delete(k); setSp(n, { replace: true }); };

  const { data, error, loading, reload } = useLoad(
    () => q<PoSummary[]>(db.from("po_summary").select("*").order("created_at", { ascending: false })), []);

  const jobs = useMemo(() => [...new Set((data || []).map((p) => p.job_number))].sort(), [data]);
  const rows = useMemo(() => {
    const fn = (GROUPS.find((g) => g[0] === group) || GROUPS[0])[2];
    const t = text.trim().toLowerCase();
    return (data || []).filter((p) => fn(p) && (!job || p.job_number === job)
      && (!t || [p.po_number, p.vendor_name, p.description, p.job_number].some((x) => (x || "").toLowerCase().includes(t))));
  }, [data, group, text, job]);
  const counts = useMemo(() => {
    const t = text.trim().toLowerCase();
    const base = (data || []).filter((p) => (!job || p.job_number === job)
      && (!t || [p.po_number, p.vendor_name, p.description, p.job_number].some((x) => (x || "").toLowerCase().includes(t))));
    return Object.fromEntries(GROUPS.map(([k, , fn]) => [k, base.filter(fn).length]));
  }, [data, text, job]);
  const total = rows.reduce((a, p) => a + centsOf(p.committed_amount), 0n);

  return (
    <Shell crumbs={[["Purchase Orders"]]}>
      <div className="ph">
        <div><h1>Purchase orders</h1><p>{rows.length} shown · {fmtCents(total)} committed</p></div>
        {can("po.create") && <div className="acts"><Link to="/purchase-orders/new" className="btn pri"><Icon n="plus" />New PO</Link></div>}
      </div>
      <div className="card">
        <div className="toolbar">
          <div className="search2"><Icon n="search" /><input placeholder="PO number, vendor, description" aria-label="Filter purchase orders" value={text} onChange={(e) => setParam("q", e.target.value)} /></div>
          <select className="sel" aria-label="Job" value={job} onChange={(e) => setParam("job", e.target.value)}>
            <option value="">All jobs</option>{jobs.map((j) => <option key={j} value={j}>{j}</option>)}</select>
          <div className="sp" />
          <div className="seg">{GROUPS.map(([k, l]) => <button key={k} className={group === k ? "on" : ""} onClick={() => setParam("g", k === "all" ? "" : k)}>{l}{data && <> <span className="ct num">{counts[k]}</span></>}</button>)}</div>
        </div>
        {loading && !data ? <Loading /> : error ? <div className="card-b"><ErrorBox msg={error} retry={reload} /></div>
          : <POTable rows={rows} empty={data?.length ? "No POs match these filters." : "No purchase orders yet."} />}
      </div>
    </Shell>
  );
}
