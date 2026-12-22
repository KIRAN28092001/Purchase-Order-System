import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { Shell } from "../components/Shell";
import { WOTable } from "./WorkOrders";
import { Coverage, SpendFlow } from "../components/Theatre";
import { POTable } from "../components/POTable";
import { BudgetCard } from "../components/Budget";
import { Badge, Empty, ErrorBox, Field, Icon, Loading, Modal, PageLoading, Stat, useToast } from "../components/ui";
import { useAuth } from "../lib/auth";
import { db, loadPeople, q, useLoad, type PoSummary, type Profile, type Project, type ProjectSummary, type WorkOrderSummary } from "../lib/data";
import { fdate, personName } from "../lib/format";
import { centsOf, fmtCents, money, toCents } from "../lib/money";
import { errText, rpc } from "../lib/supabase";

const STATUSES = ["planning", "active", "on_hold", "completed", "closed"];

export function ProjectsPage() {
  const { can } = useAuth();
  const [filter, setFilter] = useState("open");
  const [editing, setEditing] = useState<Project | "new" | null>(null);
  const { data, error, loading, reload } = useLoad(async () => {
    const [rows, people] = await Promise.all([
      q<ProjectSummary[]>(db.from("project_summary").select("*").order("job_number")),
      loadPeople(),
    ]);
    return { rows, people };
  }, []);

  const rows = (data?.rows || []).filter((p) => filter === "all" || (filter === "open" ? ["planning", "active", "on_hold"].includes(p.status) : p.status === filter));
  return (
    <Shell crumbs={[["Projects"]]}>
      <div className="ph">
        <div><h1>Projects</h1><p>Jobs you're a member of, or all jobs for company-wide roles.</p></div>
        {can("project.manage") && <div className="acts"><button className="btn pri" onClick={() => setEditing("new")}><Icon n="plus" />New project</button></div>}
      </div>
      <div className="card">
        <div className="toolbar">
          <div className="seg">{[["open", "Open"], ["completed", "Completed"], ["closed", "Closed"], ["all", "All"]].map(([k, l]) => (
            <button key={k} className={filter === k ? "on" : ""} onClick={() => setFilter(k)}>{l}</button>))}</div>
        </div>
        {loading && !data ? <Loading /> : error ? <div className="card-b"><ErrorBox msg={error} retry={reload} /></div> : rows.length === 0 ? <Empty>No projects here.</Empty> : (
          <div className="tw"><table className="t cards">
            <thead><tr><th>Job</th><th>Project</th><th>Status</th><th>Project manager</th><th className="r">Contract</th><th className="r">Committed</th><th className="r">Pending</th><th className="r">POs</th></tr></thead>
            <tbody>{rows.map((p) => (
              <tr key={p.id}>
                <td data-l="Job"><Link className="idlink" to={`/projects/${p.id}`}>{p.job_number}</Link></td>
                <td data-l="Project" className="desc">{p.name}{p.client_name && <div className="faint" style={{ fontSize: 12 }}>{p.client_name}</div>}</td>
                <td data-l="Status"><Badge s={p.status} /></td>
                <td data-l="Project manager">{personName(data!.people[p.project_manager_id || ""]) || <span className="faint">None</span>}</td>
                <td data-l="Contract" className="r num">{money(p.contract_value, false)}</td>
                <td data-l="Committed" className="r num">{money(p.committed_amount, false)}</td>
                <td data-l="Pending" className="r num">{money(p.pending_amount, false)}</td>
                <td data-l="POs" className="r num">{p.po_count}</td>
              </tr>))}</tbody>
          </table></div>)}
      </div>
      {editing && data && <ProjectForm project={editing === "new" ? null : editing} people={data.people} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); reload(); }} />}
    </Shell>
  );
}

function ProjectForm({ project, people, onClose, onSaved }: {
  project: Project | null; people: Record<string, Profile>; onClose: () => void; onSaved: (id: string) => void;
}) {
  const toast = useToast();
  const [f, setF] = useState({
    job_number: project?.job_number || "", name: project?.name || "", client_name: project?.client_name || "",
    location: project?.location || "", status: project?.status || "active",
    contract_value: project ? String(project.contract_value) : "", project_manager_id: project?.project_manager_id || "",
    start_date: project?.start_date || "", end_date: project?.end_date || "",
  });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const save = async () => {
    const cv = toCents(f.contract_value);
    if (cv === null) { setErr("Contract value must be a dollar amount with up to 2 decimals."); return; }
    setBusy(true); setErr("");
    try {
      const id = await rpc<string>("save_project", {
        p_id: project?.id || null, p_job_number: f.job_number.trim(), p_name: f.name.trim(), p_client_name: f.client_name.trim() || null,
        p_location: f.location.trim() || null, p_status: f.status, p_contract_value: f.contract_value.trim().replace(/,/g, "") || "0",
        p_project_manager: f.project_manager_id || null, p_start_date: f.start_date || null, p_end_date: f.end_date || null,
      });
      toast(project ? "Project saved" : "Project created");
      onSaved(id);
    } catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  };
  const active = Object.values(people).filter((p) => p.is_active);
  return (
    <Modal title={project ? `Edit ${project.job_number}` : "New project"} onClose={onClose} wide
      footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn pri" disabled={busy} onClick={save}>{busy ? "Saving" : "Save project"}</button></>}>
      <div className="fg" style={{ gridTemplateColumns: "repeat(2,minmax(0,1fr))" }}>
        <Field label="Job number" req hint="Letters, numbers and dashes. Used in PO numbers."><input className="inp" value={f.job_number} onChange={set("job_number")} maxLength={20} /></Field>
        <Field label="Status"><select className="sel" style={{ width: "100%" }} value={f.status} onChange={set("status")}>{STATUSES.map((s) => <option key={s} value={s}>{s.replace("_", " ").replace(/^./, (c) => c.toUpperCase())}</option>)}</select></Field>
        <Field label="Project name" req className="span2"><input className="inp" value={f.name} onChange={set("name")} maxLength={160} /></Field>
        <Field label="Client"><input className="inp" value={f.client_name} onChange={set("client_name")} maxLength={160} /></Field>
        <Field label="Location"><input className="inp" value={f.location} onChange={set("location")} maxLength={200} /></Field>
        <Field label="Contract value"><input className="inp r num" inputMode="decimal" value={f.contract_value} onChange={set("contract_value")} placeholder="0.00" /></Field>
        <Field label="Project manager"><select className="sel" style={{ width: "100%" }} value={f.project_manager_id} onChange={set("project_manager_id")}>
          <option value="">None</option>{active.map((p) => <option key={p.id} value={p.id}>{personName(p)}</option>)}</select></Field>
        <Field label="Start date"><input className="inp" type="date" value={f.start_date} onChange={set("start_date")} /></Field>
        <Field label="End date"><input className="inp" type="date" value={f.end_date} onChange={set("end_date")} /></Field>
      </div>
      {err && <div className="err" role="alert" style={{ marginTop: 14 }}>{err}</div>}
    </Modal>
  );
}

export function ProjectPage() {
  const { id = "" } = useParams();
  const { can, access } = useAuth();
  const [editing, setEditing] = useState(false);
  const [members, setMembers] = useState(false);
  const { data, error, loading, reload } = useLoad(async () => {
    const [proj, sum, pos, mem, people, wos] = await Promise.all([
      q<Project>(db.from("projects").select("*").eq("id", id).single()),
      q<ProjectSummary>(db.from("project_summary").select("*").eq("id", id).single()),
      q<PoSummary[]>(db.from("po_summary").select("*").eq("project_id", id).order("created_at", { ascending: false })),
      q<{ user_id: string }[]>(db.from("project_members").select("user_id").eq("project_id", id)),
      loadPeople(),
      q<WorkOrderSummary[]>(db.from("work_order_summary").select("*").eq("project_id", id).order("created_at", { ascending: false })),
    ]);
    return { proj, sum, pos, members: mem.map((m) => m.user_id), people, wos };
  }, [id]);

  if (loading && !data) return <Shell crumbs={[["Projects", "/projects"], ["Loading"]]}><PageLoading /></Shell>;
  if (error || !data) return <Shell crumbs={[["Projects", "/projects"], ["Not found"]]}><ErrorBox msg={error || "Project not found, or you don't have access to it."} /></Shell>;
  const { proj, sum, pos, people } = data;
  const contract = centsOf(proj.contract_value);
  const committed = centsOf(sum.committed_amount);
  const isPM = proj.project_manager_id === access?.user_id;

  return (
    <Shell crumbs={[["Projects", "/projects"], [proj.job_number]]}>
      <div className="ph">
        <div><div className="eyebrow num">Job {proj.job_number}</div><h1>{proj.name}</h1>
          <p><Badge s={proj.status} /> {proj.client_name && <> · {proj.client_name}</>}{proj.location && <> · {proj.location}</>}
            {" · PM "}{personName(people[proj.project_manager_id || ""]) || "none"}{proj.start_date && <> · {fdate(proj.start_date)}{proj.end_date && <> to {fdate(proj.end_date)}</>}</>}</p></div>
        <div className="acts">
          {(can("project.manage") || isPM) && <button className="btn" onClick={() => setMembers(true)}>Members ({data.members.length})</button>}
          {can("project.manage") && <button className="btn" onClick={() => setEditing(true)}>Edit project</button>}
          {can("po.create") && ["planning", "active"].includes(proj.status) && <Link className="btn pri" to={`/purchase-orders/new?project=${proj.id}`}><Icon n="plus" />New PO</Link>}
          {can("wo.create") && ["planning", "active"].includes(proj.status) && <Link className="btn" to={`/work-orders/new?project=${proj.id}`}><Icon n="plus" />New work order</Link>}
        </div>
      </div>
      <div className="card strip strip6 ledger" style={{ marginBottom: 12 }}>
        <Stat l="Contract value" v={money(proj.contract_value, false)} />
        <Stat l="Committed" v={fmtCents(committed, false)} s={sum.wo_count ? `${sum.po_count} POs, ${sum.wo_count} work orders` : `${sum.po_count} POs`} />
        <Stat l="Pending approval" v={money(sum.pending_amount, false)} s={`${sum.review_count} in review`} />
        <Stat l="Uncommitted" v={fmtCents(contract - committed, false)} bad={contract - committed < 0n} s="Contract less committed" />
        <Stat l="Invoiced" v={can("finance.view") ? money(sum.invoiced_amount, false) : "Not shown"} s={can("finance.view") ? `${money(sum.received_amount, false)} received` : undefined} />
        <Stat l="Paid" v={can("finance.view") ? money(sum.paid_amount, false) : "Not shown"} />
      </div>
      <nav className="secnav no-print" aria-label="On this page">
        {[["sec-overview", "Overview"], ["sec-budget", "Budget"], ["sec-pos", `Purchase orders (${pos.length})`], ["sec-wos", `Work orders (${data.wos.length})`]].map(([k, l]) => (
          <button key={k} type="button" onClick={() => document.getElementById(k)?.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" })}>{l}</button>))}
      </nav>
      <div id="sec-overview" className={`grid ${can("finance.view") ? "g-7-5" : ""}`} style={{ marginBottom: 16 }}>
        {contract > 0n ? <Coverage contract={Number(contract) / 100} committed={Number(committed) / 100} pending={Number(sum.pending_amount) || 0} />
          : <div className="card card-b faint">No contract value set, so there's no coverage to show.</div>}
        {can("finance.view") && <SpendFlow committed={Number(committed) / 100} received={Number(sum.received_amount) || 0} invoiced={Number(sum.invoiced_amount) || 0} paid={Number(sum.paid_amount) || 0} />}
      </div>
      <div id="sec-budget" style={{ marginBottom: 16 }}><BudgetCard projectId={proj.id} jobNumber={proj.job_number} /></div>
      <div id="sec-pos" className="card">
        <div className="card-h"><h2>Purchase orders</h2></div>
        <POTable rows={pos} showJob={false} empty="No purchase orders on this project yet." />
      </div>
      <div id="sec-wos" className="card" style={{ marginTop: 16 }}>
        <div className="card-h"><h2>Work orders</h2></div>
        <WOTable rows={data.wos} showJob={false} empty="No work orders on this project yet." />
      </div>
      {editing && <ProjectForm project={proj} people={people} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); reload(); }} />}
      {members && <MembersForm project={proj} people={people} current={data.members} onClose={() => setMembers(false)} onSaved={() => { setMembers(false); reload(); }} />}
    </Shell>
  );
}

function MembersForm({ project, people, current, onClose, onSaved }: {
  project: Project; people: Record<string, Profile>; current: string[]; onClose: () => void; onSaved: () => void;
}) {
  const toast = useToast();
  const [sel, setSel] = useState<string[]>(current);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const active = Object.values(people).filter((p) => p.is_active);
  const save = async () => {
    setBusy(true); setErr("");
    try { await rpc("set_project_members", { p_project: project.id, p_users: sel }); toast("Members saved"); onSaved(); }
    catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  };
  return (
    <Modal title={`Members of ${project.job_number}`} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn pri" disabled={busy} onClick={save}>{busy ? "Saving" : "Save members"}</button></>}>
      <p className="muted" style={{ marginTop: 0 }}>Members see this project and act on it with their roles. Company-wide roles see every project already.</p>
      <div className="stack" style={{ maxHeight: 360, overflow: "auto" }}>
        {active.map((p) => (
          <label key={p.id} className="check">
            <input type="checkbox" checked={sel.includes(p.id)} onChange={(e) => setSel(e.target.checked ? [...sel, p.id] : sel.filter((x) => x !== p.id))} />
            <span>{personName(p)}{p.job_title && <span className="faint"> · {p.job_title}</span>}</span>
          </label>))}
      </div>
      {err && <div className="err" role="alert" style={{ marginTop: 14 }}>{err}</div>}
    </Modal>
  );
}
