import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Shell } from "../components/Shell";
import { PoStatus } from "../components/POTable";
import { Badge, Empty, ErrorBox, Icon, Loading } from "../components/ui";
import { db, loadPeople, q, useLoad, type PoSummary, type Receipt } from "../lib/data";
import { fdate, personName } from "../lib/format";
import { money } from "../lib/money";

export function ReceivingPage() {
  const [text, setText] = useState("");
  const { data, error, loading, reload } = useLoad(async () => {
    const [open, recent, people] = await Promise.all([
      q<PoSummary[]>(db.from("po_summary").select("*").in("status", ["approved", "issued", "partially_received"]).order("created_at")),
      q<Receipt[]>(db.from("goods_receipts").select("*").order("created_at", { ascending: false }).limit(25)),
      loadPeople(),
    ]);
    const ids = [...new Set(recent.map((g) => g.po_id))];
    const names = ids.length ? await q<{ id: string; vendor_name: string }[]>(db.from("po_summary").select("id,vendor_name").in("id", ids)) : [];
    return { open, recent, people, vendor: Object.fromEntries(names.map((n) => [n.id, n.vendor_name])) };
  }, []);
  const t = text.trim().toLowerCase();
  const open = useMemo(() => (data?.open || []).filter((p) => !t || [p.po_number, p.vendor_name, p.description, p.job_number]
    .some((x) => (x || "").toLowerCase().includes(t))), [data, t]);

  return (
    <Shell crumbs={[["Receiving"]]}>
      <div className="ph"><div><h1>Receiving</h1><p>Record deliveries and returns against approved POs. Receiving doesn't change PO totals.</p></div></div>
      {loading && !data ? <Loading /> : error || !data ? <ErrorBox msg={error || ""} retry={reload} /> : (
        <div className="grid g-doc rcv-page">
          <div className="card">
            <div className="card-h"><h2>Waiting for delivery</h2></div>
            <div className="toolbar"><div className="search2"><Icon n="search" /><input placeholder="PO number, vendor, job" aria-label="Filter POs" value={text} onChange={(e) => setText(e.target.value)} /></div></div>
            {open.length === 0 ? <Empty>{data.open.length ? "No POs match." : "No approved POs are waiting for delivery."}</Empty> : (
              <div className="tw"><table className="t cards">
                <thead><tr><th>PO number</th><th>Job</th><th>Vendor</th><th>Status</th><th className="r">Committed</th><th className="r">Received</th><th><span className="sr">Actions</span></th></tr></thead>
                <tbody>{open.map((p) => (
                  <tr key={p.id}>
                    <td data-l="PO number"><Link className="idlink" to={`/purchase-orders/${p.id}`}>{p.po_number}</Link></td>
                    <td data-l="Job">{p.job_number}</td>
                    <td data-l="Vendor" className="desc">{p.vendor_name}<div className="faint" style={{ fontSize: 12 }}>{p.description}</div></td>
                    <td data-l="Status"><PoStatus po={p} /></td>
                    <td data-l="Committed" className="r num">{money(p.committed_amount)}</td>
                    <td data-l="Received" className="r num">{money(p.received_amount)}</td>
                    <td className="r"><Link className="btn sm pri" to={`/purchase-orders/${p.id}?receive=1`}>Receive</Link></td>
                  </tr>))}</tbody>
              </table></div>)}
          </div>
          <div className="card">
            <div className="card-h"><h2>Recent receipts and returns</h2></div>
            {data.recent.length === 0 ? <Empty>Nothing recorded yet.</Empty> : (
              <ul className="list">{data.recent.map((g) => (
                <li key={g.id} style={{ opacity: g.status === "voided" ? 0.6 : 1 }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="t1"><Link to={`/purchase-orders/${g.po_id}`} className="num">{g.grn_number}</Link></div>
                    <div className="t2">{fdate(g.received_on)} · {personName(data.people[g.created_by])}{data.vendor[g.po_id] ? ` · ${data.vendor[g.po_id]}` : ""}</div>
                  </div>
                  {g.status === "voided" ? <Badge s="voided" /> : <Badge s={g.kind === "return" ? "on_hold" : "received"} text={g.kind === "return" ? "Return" : "Receipt"} />}
                </li>))}</ul>)}
          </div>
        </div>)}
    </Shell>
  );
}
