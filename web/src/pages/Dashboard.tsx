import { Link } from "react-router-dom";
import { Shell } from "../components/Shell";
import { POTable } from "../components/POTable";
import { MiniCoverage, Pipeline } from "../components/Theatre";
import { ErrorBox, Icon, Kpi, Loading } from "../components/ui";
import { useAuth } from "../lib/auth";
import { db, q, useLoad, type PoSummary, type ProjectSummary } from "../lib/data";
import { centsOf, fmtCents, money } from "../lib/money";
import { rpc } from "../lib/supabase";

export function Dashboard() {
  const { access, can } = useAuth();
  const { data, error, loading, reload } = useLoad(async () => {
    const [pos, projects, queue] = await Promise.all([
      q<PoSummary[]>(db.from("po_summary").select("*").order("created_at", { ascending: false })),
      q<ProjectSummary[]>(db.from("project_summary").select("*").in("status", ["planning", "active", "on_hold"]).order("job_number")),
      rpc<string[]>("my_approval_queue"),
    ]);
    return { pos, projects, queue };
  }, []);

  const first = (access?.full_name || "").split(" ")[0];
  let body;
  if (loading && !data) body = <Loading />;
  else if (error) body = <ErrorBox msg={error} retry={reload} />;
  else if (data) {
    const live = data.pos.filter((p) => p.status !== "voided");
    const sum = (f: (p: PoSummary) => number | null) => live.reduce((a, p) => a + centsOf(f(p)), 0n);
    const committed = sum((p) => p.committed_amount);
    const pending = sum((p) => p.pending_amount);
    const drafts = live.filter((p) => p.status === "draft");
    const open = live.filter((p) => ["approved", "issued", "partially_received"].includes(p.status));
    const inReview = live.filter((p) => Number(p.pending_amount) > 0).length;
    const queue = data.pos.filter((p) => data.queue.includes(p.id));
    body = (
      <>
        <div className="grid g4" style={{ marginBottom: 16 }}>
          <Kpi l="Committed" v={fmtCents(committed, false)} s="Approved PO value, latest revision" color="var(--accent)" />
          <Kpi l="Pending approval" v={fmtCents(pending, false)} s={`${inReview} ${inReview === 1 ? "PO" : "POs"} in review`} color="var(--amber)" />
          <Kpi l="Open POs" v={String(open.length)} s="Approved or issued, not closed" color="var(--green)" />
          <Kpi l="Drafts" v={String(drafts.length)} s="Not yet submitted. Not a commitment." color="var(--text-3)" />
        </div>
        <div className="grid g-7-5" style={{ marginBottom: 16 }}>
          <div className="card">
            <div className="card-h"><h3>Projects</h3><div className="acts"><span className="cov-key" aria-hidden="true"><i className="c1" />Committed <i className="c2" />Pending</span><Link to="/projects" className="btn sm ghost">All projects</Link></div></div>
            {data.projects.length === 0 ? <div className="empty">No active projects you can see.</div> : (
              <div className="tw"><table className="t cards">
                <thead><tr><th>Job</th><th>Project</th><th className="r">Contract</th><th className="r">Committed</th><th>Of contract</th></tr></thead>
                <tbody>{data.projects.map((p) => {
                  const c = centsOf(p.contract_value);
                  return (
                    <tr key={p.id}>
                      <td data-l="Job"><Link className="idlink" to={`/projects/${p.id}`}>{p.job_number}</Link></td>
                      <td data-l="Project" className="desc">{p.name}</td>
                      <td data-l="Contract" className="r num">{money(p.contract_value, false)}</td>
                      <td data-l="Committed" className="r num">{money(p.committed_amount, false)}</td>
                      <td data-l="Of contract" style={{ minWidth: 160 }}>{c > 0n ? <MiniCoverage contract={Number(c) / 100} committed={Number(centsOf(p.committed_amount)) / 100} pending={Number(p.pending_amount) || 0} /> : <span className="faint">No contract value</span>}</td>
                    </tr>);
                })}</tbody>
              </table></div>)}
          </div>
          <div className="stack">
          <div className="card">
            <div className="card-h"><h3>Waiting for your approval</h3>{queue.length > 0 && <div className="acts"><Link to="/approvals" className="btn sm ghost">Open queue</Link></div>}</div>
            {queue.length === 0 ? <div className="empty">Nothing is waiting on you.</div> : (
              <ul className="list">{queue.slice(0, 6).map((p) => (
                <li key={p.id}>
                  <Icon n="clock" className="i ico" />
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div className="t1"><Link to={`/purchase-orders/${p.id}`}>{p.po_number}</Link> · {p.vendor_name}</div>
                    <div className="t2" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{p.description}</div>
                  </div>
                  <b className="num">{money(p.pending_amount)}</b>
                </li>))}</ul>)}
          </div>
          <Pipeline pos={live} />
          </div>
        </div>
        <div className="card">
          <div className="card-h"><h3>Recent purchase orders</h3><div className="acts"><Link to="/purchase-orders" className="btn sm ghost">All POs</Link></div></div>
          <POTable rows={data.pos.slice(0, 10)} empty="No purchase orders yet. Create the first one from a project." />
        </div>
      </>
    );
  }

  return (
    <Shell crumbs={[["Dashboard"]]}>
      <div className="ph">
        <div><h1>{first ? `Hi ${first}` : "Dashboard"}</h1><p>Commitments, approvals and recent purchase orders across the projects you can see.</p></div>
        {can("po.create") && <div className="acts"><Link to="/purchase-orders/new" className="btn pri"><Icon n="plus" />New PO</Link></div>}
      </div>
      {body}
    </Shell>
  );
}
