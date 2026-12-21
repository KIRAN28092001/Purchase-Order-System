import { useNavigate } from "react-router-dom";
import type { PoSummary } from "../lib/data";
import { fdate, revLabel } from "../lib/format";
import { money } from "../lib/money";
import { Badge, Empty } from "./ui";

/** Shows the open revision's state when a PO has one in progress. */
export function PoStatus({ po }: { po: PoSummary }) {
  return (
    <span style={{ display: "inline-flex", gap: 4, flexWrap: "wrap" }}>
      <Badge s={po.status} />
      {po.open_revision_no ? <Badge s={po.open_revision_status || "draft"} text={`${revLabel(po.open_revision_no)} ${po.open_revision_status === "under_review" ? "in review" : po.open_revision_status === "revision_requested" ? "changes asked" : "draft"}`} /> : null}
    </span>
  );
}

export function POTable({ rows, empty = "No purchase orders yet.", showJob = true }: {
  rows: PoSummary[]; empty?: string; showJob?: boolean;
}) {
  const nav = useNavigate();
  if (rows.length === 0) return <Empty>{empty}</Empty>;
  return (
    <div className="tw">
      <table className="t cards">
        <thead><tr>
          <th>PO number</th>{showJob && <th>Job</th>}<th>Vendor</th><th>Description</th><th>Status</th>
          <th className="r">Original</th><th className="r">Current</th><th className="r">Committed</th><th>Created</th>
        </tr></thead>
        <tbody>
          {rows.map((p) => (
            <tr key={p.id} onClick={() => nav(`/purchase-orders/${p.id}`)} style={{ cursor: "pointer" }}>
              <td data-l="PO number"><a className="idlink" href={`/purchase-orders/${p.id}`} onClick={(e) => { e.preventDefault(); nav(`/purchase-orders/${p.id}`); }}>{p.po_number}</a></td>
              {showJob && <td data-l="Job">{p.job_number}</td>}
              <td data-l="Vendor">{p.vendor_name}</td>
              <td data-l="Description" className="desc" style={{ maxWidth: 260, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{p.description}</td>
              <td data-l="Status"><PoStatus po={p} /></td>
              <td data-l="Original" className="r num">{money(p.original_amount)}</td>
              <td data-l="Current" className="r num">{money(p.current_amount)}</td>
              <td data-l="Committed" className="r num">{money(p.committed_amount)}</td>
              <td data-l="Created">{fdate(p.created_at)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
