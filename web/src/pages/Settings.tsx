import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Shell } from "../components/Shell";
import { Badge, Empty, ErrorBox, Field, Icon, Loading, Modal, useToast } from "../components/ui";
import { useAuth } from "../lib/auth";
import { db, loadPeople, q, useLoad, type CostCode, type Department, type Profile } from "../lib/data";
import { fdate, fdatetime, personName } from "../lib/format";
import { money, toCents } from "../lib/money";
import { edgeFn, errText, rpc } from "../lib/supabase";

type Role = { id: string; name: string; description: string | null; company_wide: boolean };

export function SettingsPage() {
  const { can } = useAuth();
  const tabs = ([["users", "Users", can("users.manage")], ["approvals", "Approval rules", can("settings.manage")],
    ["numbering", "PO numbering", can("numbering.configure")], ["codes", "Cost codes", can("settings.manage")], ["company", "Company", can("settings.manage")]] as [string, string, boolean][]).filter((t) => t[2]);
  const [sp, setSp] = useSearchParams();
  const tab = tabs.find((t) => t[0] === sp.get("tab"))?.[0] || tabs[0]?.[0];
  return (
    <Shell crumbs={[["Settings"]]}>
      <div className="ph"><div><h1>Settings</h1><p>Every change here is written to the audit log.</p></div></div>
      {tabs.length === 0 ? <ErrorBox msg="You don't have access to settings." /> : <>
        <div className="tabs">{tabs.map(([k, l]) => <a key={k} href={`?tab=${k}`} className={tab === k ? "on" : ""} onClick={(e) => { e.preventDefault(); setSp({ tab: k }); }}>{l}</a>)}</div>
        {tab === "users" && <Users />}
        {tab === "approvals" && <ApprovalRules />}
        {tab === "numbering" && <Numbering />}
        {tab === "codes" && <CostCodes />}
        {tab === "company" && <Company />}
      </>}
    </Shell>
  );
}

// ---------------- users ----------------
type Invite = { id: string; email: string; full_name: string; roles: string[]; user_id: string | null; invited_by_name: string | null;
  invited_at: string; last_sent_at: string | null; send_count: number; last_error: string | null; accepted: boolean;
  /** Waiting without an invite (an account made another way): approve by user, turn down by removing. */
  direct?: boolean };
type Waiting = { id: string; email: string; full_name: string; job_title: string | null; created_at: string; last_sign_in_at: string | null };

function Users() {
  const toast = useToast();
  const [editing, setEditing] = useState<Profile | null>(null);
  const [inviting, setInviting] = useState<Invite | "new" | null>(null);
  const [cancelling, setCancelling] = useState<Invite | null>(null);
  const [approving, setApproving] = useState<Invite | null>(null);
  const [show, setShow] = useState<"all" | "waiting" | "removed">("all");
  const [restoring, setRestoring] = useState<Profile | null>(null);
  const { data, error, loading, reload } = useLoad(async () => {
    const [people, roles, ur, depts, invites, waiting] = await Promise.all([
      loadPeople(),
      q<Role[]>(db.from("roles").select("id,name,description,company_wide").order("name")),
      q<{ user_id: string; role_id: string }[]>(db.from("user_roles").select("user_id,role_id")),
      q<Department[]>(db.from("departments").select("*").order("name")),
      rpc<Invite[]>("admin_invites"),
      rpc<Waiting[]>("waiting_users"),
    ]);
    const byUser: Record<string, string[]> = {};
    for (const r of ur) (byUser[r.user_id] ||= []).push(r.role_id);
    // People waiting without an invite join the approval card, shaped like an accepted invite.
    const direct: Invite[] = waiting.map((w) => ({ id: `u:${w.id}`, email: w.email, full_name: w.full_name || w.email, roles: [], user_id: w.id,
      invited_by_name: null, invited_at: w.created_at, last_sent_at: null, send_count: 0, last_error: null, accepted: true, direct: true }));
    return { people: Object.values(people), roles, byUser, depts, invites: [...invites, ...direct] };
  }, []);
  if (loading && !data) return <Loading />;
  if (error || !data) return <ErrorBox msg={error || ""} retry={reload} />;
  const roleName = Object.fromEntries(data.roles.map((r) => [r.id, r.name]));
  const open = data.invites.filter((i) => !i.accepted);
  const ready = data.invites.filter((i) => i.accepted);
  const invitedIds = new Set(data.invites.map((i) => i.user_id).filter(Boolean));
  const removed = data.people.filter((p) => p.removed_at);
  const current = data.people.filter((p) => !p.removed_at && !invitedIds.has(p.id));
  const waiting = current.filter((p) => !p.is_active);
  const rows = show === "removed" ? removed : show === "waiting" ? waiting : current;
  return (
    <div className="stack">
      {ready.length > 0 && <div className="card">
        <div className="card-h"><h2>Waiting for approval</h2><div className="acts"><span className="faint" style={{ fontSize: 12.5 }}>Signed in and waiting for access</span></div></div>
        <div className="tw"><table className="t cards">
          <thead><tr><th>Name</th><th>Email</th><th>Roles asked for</th><th>Since</th><th><span className="sr">Actions</span></th></tr></thead>
          <tbody>{ready.map((i) => (
            <tr key={i.id}>
              <td data-l="Name">{i.full_name}</td>
              <td data-l="Email" className="desc">{i.email}</td>
              <td data-l="Roles asked for">{i.direct ? <span className="faint">None, not invited</span> : i.roles.map((r) => roleName[r] || r).join(", ")}</td>
              <td data-l="Since">{fdate(i.invited_at)}{i.invited_by_name && <div className="faint" style={{ fontSize: 12 }}>invited by {i.invited_by_name}</div>}</td>
              <td className="r" style={{ whiteSpace: "nowrap" }}>
                <button className="btn pri sm" onClick={() => setApproving(i)}>Approve</button>{" "}
                <button className="btn sm ghost" onClick={() => setCancelling(i)}>Turn down</button></td>
            </tr>))}</tbody>
        </table></div>
      </div>}
      {open.length > 0 && <div className="card">
        <div className="card-h"><h2>Invited</h2><div className="acts"><span className="faint" style={{ fontSize: 12.5 }}>Waiting for them to choose a password</span></div></div>
        <div className="tw"><table className="t cards">
          <thead><tr><th>Name</th><th>Email</th><th>Roles</th><th>Invited</th><th><span className="sr">Actions</span></th></tr></thead>
          <tbody>{open.map((i) => (
            <tr key={i.id}>
              <td data-l="Name">{i.full_name}</td>
              <td data-l="Email" className="desc">{i.email}</td>
              <td data-l="Roles">{i.roles.map((r) => roleName[r] || r).join(", ")}</td>
              <td data-l="Invited">{i.last_sent_at ? fdatetime(i.last_sent_at) : fdate(i.invited_at)}{i.invited_by_name && <div className="faint" style={{ fontSize: 12 }}>by {i.invited_by_name}{i.send_count > 1 ? `, sent ${i.send_count} times` : ""}</div>}
                {i.last_error && <div className="err" style={{ fontSize: 12, marginTop: 4 }}>{i.last_error}</div>}</td>
              <td className="r" style={{ whiteSpace: "nowrap" }}>
                <button className="btn sm" onClick={() => setInviting(i)}>Resend</button>{" "}
                <button className="btn sm ghost" onClick={() => setCancelling(i)}>Cancel invite</button></td>
            </tr>))}</tbody>
        </table></div>
      </div>}
      <div className="card">
        <div className="toolbar">
          <div className="seg"><button className={show === "all" ? "on" : ""} onClick={() => setShow("all")}>All users</button>
            <button className={show === "waiting" ? "on" : ""} onClick={() => setShow("waiting")}>Inactive ({waiting.length})</button>
            {removed.length > 0 && <button className={show === "removed" ? "on" : ""} onClick={() => setShow("removed")}>Removed ({removed.length})</button>}</div>
          <div className="sp" />
          <button className="btn pri sm" onClick={() => setInviting("new")}><Icon n="plus" />Invite people</button>
        </div>
        {rows.length === 0 ? <Empty>No users here.</Empty> : (
          <div className="tw"><table className="t cards">
            <thead><tr><th>Name</th><th>Email</th><th>Roles</th><th>Status</th><th>Joined</th><th><span className="sr">Actions</span></th></tr></thead>
            <tbody>{rows.map((p) => (
              <tr key={p.id}>
                <td data-l="Name">{p.full_name || <span className="faint">No name</span>}{p.job_title && <div className="faint" style={{ fontSize: 12 }}>{p.job_title}</div>}</td>
                <td data-l="Email" className="desc">{p.email}</td>
                <td data-l="Roles">{(data.byUser[p.id] || []).map((r) => roleName[r]).join(", ") || <span className="faint">None</span>}</td>
                <td data-l="Status">{p.removed_at
                  ? <><Badge s="rejected" text="Removed" /><div className="faint" style={{ fontSize: 12, marginTop: 4 }}>{fdate(p.removed_at)}{p.remove_reason ? `: ${p.remove_reason}` : ""}</div></>
                  : p.is_active ? <Badge s="active" /> : <Badge s="pending" text="Inactive" />}</td>
                <td data-l="Joined">{fdate(p.created_at)}</td>
                <td className="r">{p.removed_at
                  ? <button className="btn sm" onClick={() => setRestoring(p)}>Restore</button>
                  : <button className="btn sm" onClick={() => setEditing(p)}>Edit</button>}</td>
              </tr>))}</tbody>
          </table></div>)}
        <p className="faint" style={{ fontSize: 12.5, margin: 0, padding: "10px 16px 14px" }}>Everyone starts inactive. Invited people get access once you approve them, after they choose a password.</p>
      </div>
      {editing && <UserForm user={editing} roles={data.roles} depts={data.depts} current={data.byUser[editing.id] || []}
        onClose={() => setEditing(null)} onSaved={() => { setEditing(null); reload(); }} />}
      {restoring && <Modal title={`Restore ${restoring.full_name || restoring.email}`} onClose={() => setRestoring(null)}
        footer={<><button className="btn" onClick={() => setRestoring(null)}>Cancel</button>
          <button className="btn pri" onClick={async () => {
            try { await edgeFn("remove-user", { action: "restore", user_id: restoring.id }); toast(`${restoring.full_name || restoring.email} restored`); setRestoring(null); setShow("all"); reload(); }
            catch (e) { toast(errText(e), true); }
          }}>Restore</button></>}>
        <p style={{ margin: 0 }}>They can sign in again with their old password, but they stay inactive with no roles until you edit them and give them access.</p>
      </Modal>}
      {inviting && <InviteForm invite={inviting === "new" ? null : inviting} roles={data.roles} depts={data.depts}
        onClose={() => setInviting(null)} onSent={(email, again) => { setInviting(null); toast(again ? `Invitation sent again to ${email}` : `Invitation sent to ${email}`); reload(); }} />}
      {cancelling && <Modal title={cancelling.accepted ? `Turn down ${cancelling.full_name}` : `Cancel the invite to ${cancelling.email}`} onClose={() => setCancelling(null)}
        footer={<><button className="btn" onClick={() => setCancelling(null)}>Back</button>
          <button className="btn danger" onClick={async () => {
            try {
              if (cancelling.direct) await edgeFn("remove-user", { action: "remove", user_id: cancelling.user_id, reason: "Turned down" });
              else await rpc("cancel_user_invite", { p_invite: cancelling.id });
              toast(cancelling.accepted ? "Turned down" : "Invite cancelled"); setCancelling(null); reload();
            }
            catch (e) { toast(errText(e), true); }
          }}>{cancelling.accepted ? "Turn down" : "Cancel invite"}</button></>}>
        <p style={{ margin: 0 }}>{cancelling.direct
          ? "They can't sign in any more, and they move to the Removed list. You can restore them from there."
          : "Their account stays inactive with no roles, so they can't see anything. You can invite them again later."}</p>
      </Modal>}
      {approving && <ApproveForm invite={approving} roles={data.roles} onClose={() => setApproving(null)}
        onDone={() => { toast(`${approving.full_name} approved`); setApproving(null); reload(); }} />}
    </div>
  );
}

function RemoveUserForm({ user, onClose, onRemoved }: { user: Profile; onClose: () => void; onRemoved: () => void }) {
  const toast = useToast();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const name = user.full_name || user.email;
  const run = async () => {
    setBusy(true); setErr("");
    try { await edgeFn("remove-user", { action: "remove", user_id: user.id, reason: reason.trim() }); toast(`${name} removed`); onRemoved(); }
    catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  };
  return (
    <Modal title={`Remove ${name}`} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn danger" disabled={busy || reason.trim().length < 2} onClick={run}>{busy ? "Removing" : "Remove user"}</button></>}>
      <p style={{ marginTop: 0 }}>{user.email} won't be able to sign in. Their roles and project access are taken away, and they leave the user list.
        Their name stays on the purchase orders, approvals and history they took part in. You can restore them later from the Removed list.</p>
      <Field label="Reason" req><input className="inp" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="For example, left the company" autoFocus /></Field>
      {err && <div className="err" role="alert" style={{ marginTop: 12 }}>{err}</div>}
    </Modal>
  );
}

function ApproveForm({ invite, roles, onClose, onDone }: { invite: Invite; roles: Role[]; onClose: () => void; onDone: () => void }) {
  const [sel, setSel] = useState<string[]>(invite.roles);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const run = async () => {
    if (sel.length === 0) { setErr("Choose at least one role."); return; }
    setBusy(true); setErr("");
    try {
      if (invite.direct) await rpc("approve_user", { p_user: invite.user_id, p_roles: sel });
      else await rpc("approve_user_invite", { p_invite: invite.id, p_roles: sel });
      onDone();
    }
    catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  };
  return (
    <Modal title={`Approve ${invite.full_name}`} onClose={onClose} wide
      footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn pri" disabled={busy} onClick={run}>{busy ? "Approving" : "Approve"}</button></>}>
      <p className="muted" style={{ marginTop: 0 }}>{invite.email} gets access with these roles and an email saying they can sign in. {invite.direct ? "They weren't invited, so choose their roles." : "The roles from the invite are ticked; change them if needed."}</p>
      <div className="grid g2" style={{ gap: 8 }}>
        {roles.map((r) => (
          <label key={r.id} className="check" style={{ alignItems: "flex-start" }}>
            <input type="checkbox" checked={sel.includes(r.id)} onChange={(e) => setSel(e.target.checked ? [...sel, r.id] : sel.filter((x) => x !== r.id))} />
            <span><b>{r.name}</b>{r.company_wide && <span className="faint"> · all projects</span>}{r.description && <div className="faint" style={{ fontSize: 12 }}>{r.description}</div>}</span>
          </label>))}
      </div>
      {err && <div className="err" role="alert" style={{ marginTop: 14 }}>{err}</div>}
    </Modal>
  );
}

function InviteForm({ invite, roles, depts, onClose, onSent }: {
  invite: Invite | null; roles: Role[]; depts: Department[]; onClose: () => void; onSent: (email: string, again: boolean) => void;
}) {
  const [f, setF] = useState({ email: invite?.email || "", full_name: invite?.full_name || "", job_title: "", department_id: "" });
  const [sel, setSel] = useState<string[]>(invite?.roles || []);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const send = async () => {
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(f.email.trim())) { setErr("Enter a valid email address."); return; }
    if (f.full_name.trim().length < 2) { setErr("Enter their name."); return; }
    if (sel.length === 0) { setErr("Choose at least one role."); return; }
    setBusy(true); setErr("");
    try {
      const r = await edgeFn<{ email: string; again: boolean }>("invite-user", { email: f.email.trim(), full_name: f.full_name.trim(), roles: sel,
        job_title: f.job_title.trim() || null, department_id: f.department_id || null });
      onSent(r.email, r.again);
    } catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  };
  return (
    <Modal title={invite ? `Send the invite to ${invite.email} again` : "Invite people"} onClose={onClose} wide
      footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn pri" disabled={busy} onClick={send}>{busy ? "Sending" : "Send invitation"}</button></>}>
      <p className="muted" style={{ marginTop: 0 }}>For people at MC Aquatic Construction. They get an email with a link and choose a password. Then you approve them here,
        and they get access with the roles you pick. Subcontractors don't need an account: they sign work orders from the link in their email.</p>
      <div className="fg" style={{ gridTemplateColumns: "repeat(2,minmax(0,1fr))" }}>
        <Field label="Email" req><input className="inp" type="email" value={f.email} maxLength={254} readOnly={Boolean(invite)} autoFocus={!invite}
          onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
        <Field label="Full name" req><input className="inp" value={f.full_name} maxLength={120} onChange={(e) => setF({ ...f, full_name: e.target.value })} /></Field>
        <Field label="Job title"><input className="inp" value={f.job_title} maxLength={120} onChange={(e) => setF({ ...f, job_title: e.target.value })} /></Field>
        {depts.length > 0 ? <Field label="Department"><select className="sel" style={{ width: "100%" }} value={f.department_id} onChange={(e) => setF({ ...f, department_id: e.target.value })}>
          <option value="">None</option>{depts.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></Field> : <div />}
      </div>
      <h3 style={{ margin: "18px 0 8px" }}>Roles</h3>
      <div className="grid g2" style={{ gap: 8 }}>
        {roles.map((r) => (
          <label key={r.id} className="check" style={{ alignItems: "flex-start" }}>
            <input type="checkbox" checked={sel.includes(r.id)} onChange={(e) => setSel(e.target.checked ? [...sel, r.id] : sel.filter((x) => x !== r.id))} />
            <span><b>{r.name}</b>{r.company_wide && <span className="faint"> · all projects</span>}{r.description && <div className="faint" style={{ fontSize: 12 }}>{r.description}</div>}</span>
          </label>))}
      </div>
      <p className="faint" style={{ fontSize: 12.5 }}>Roles without "all projects" only see projects they are added to as a member.</p>
      {err && <div className="err" role="alert" style={{ marginTop: 14 }}>{err}</div>}
    </Modal>
  );
}

function UserForm({ user, roles, depts, current, onClose, onSaved }: {
  user: Profile; roles: Role[]; depts: Department[]; current: string[]; onClose: () => void; onSaved: () => void;
}) {
  const toast = useToast();
  const { access, refresh } = useAuth();
  const [f, setF] = useState({ full_name: user.full_name, job_title: user.job_title || "", phone: user.phone || "",
    employee_code: user.employee_code || "", department_id: user.department_id || "", is_active: user.is_active });
  const [sel, setSel] = useState<string[]>(current);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [removing, setRemoving] = useState(false);
  if (removing) return <RemoveUserForm user={user} onClose={() => setRemoving(false)} onRemoved={onSaved} />;
  const save = async () => {
    if (f.is_active && sel.length === 0) { setErr("Give an active user at least one role."); return; }
    setBusy(true); setErr("");
    try {
      await rpc("admin_set_user", { p_user: user.id, p_active: f.is_active, p_full_name: f.full_name.trim() || null,
        p_employee_code: f.employee_code.trim() || null, p_job_title: f.job_title.trim() || null, p_phone: f.phone.trim() || null,
        p_department: f.department_id || null });
      await rpc("admin_set_user_roles", { p_user: user.id, p_roles: sel });
      toast("User saved");
      if (user.id === access?.user_id) await refresh();
      onSaved();
    } catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  };
  return (
    <Modal title={`Edit ${user.full_name || user.email}`} onClose={onClose} wide
      footer={<>{user.id !== access?.user_id && <button className="btn danger" style={{ marginRight: "auto" }} onClick={() => setRemoving(true)}>Remove user</button>}
        <button className="btn" onClick={onClose}>Cancel</button><button className="btn pri" disabled={busy} onClick={save}>{busy ? "Saving" : "Save user"}</button></>}>
      <div className="fg" style={{ gridTemplateColumns: "repeat(2,minmax(0,1fr))" }}>
        <Field label="Full name"><input className="inp" value={f.full_name} maxLength={120} onChange={(e) => setF({ ...f, full_name: e.target.value })} /></Field>
        <Field label="Email"><input className="inp" value={user.email} readOnly /></Field>
        <Field label="Job title"><input className="inp" value={f.job_title} maxLength={120} onChange={(e) => setF({ ...f, job_title: e.target.value })} /></Field>
        <Field label="Phone"><input className="inp" value={f.phone} maxLength={40} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
        <Field label="Employee code"><input className="inp" value={f.employee_code} maxLength={40} onChange={(e) => setF({ ...f, employee_code: e.target.value })} /></Field>
        {depts.length > 0 ? <Field label="Department"><select className="sel" style={{ width: "100%" }} value={f.department_id} onChange={(e) => setF({ ...f, department_id: e.target.value })}>
          <option value="">None</option>{depts.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></Field> : <div />}
        <label className="check span2"><input type="checkbox" checked={f.is_active} onChange={(e) => setF({ ...f, is_active: e.target.checked })} /> Active. Inactive users can sign in but see nothing.</label>
      </div>
      <h3 style={{ margin: "18px 0 8px" }}>Roles</h3>
      <div className="grid g2" style={{ gap: 8 }}>
        {roles.map((r) => (
          <label key={r.id} className="check" style={{ alignItems: "flex-start" }}>
            <input type="checkbox" checked={sel.includes(r.id)} onChange={(e) => setSel(e.target.checked ? [...sel, r.id] : sel.filter((x) => x !== r.id))} />
            <span><b>{r.name}</b>{r.company_wide && <span className="faint"> · all projects</span>}{r.description && <div className="faint" style={{ fontSize: 12 }}>{r.description}</div>}</span>
          </label>))}
      </div>
      <p className="faint" style={{ fontSize: 12.5 }}>Roles without "all projects" only see projects the user is a member of.</p>
      {err && <div className="err" role="alert" style={{ marginTop: 14 }}>{err}</div>}
    </Modal>
  );
}

// ---------------- approval rules ----------------
type Rule = { id: string; level: number; min_amount: number; approver_kind: string; approver_role_id: string | null; approver_user_id: string | null };

function ApprovalRules() {
  const [editing, setEditing] = useState<Rule | "new" | null>(null);
  const [removing, setRemoving] = useState<Rule | null>(null);
  const toast = useToast();
  const { data, error, loading, reload } = useLoad(async () => {
    const [rules, roles, people] = await Promise.all([
      q<Rule[]>(db.from("approval_rules").select("*").eq("is_active", true).order("level")),
      q<Role[]>(db.from("roles").select("id,name,description,company_wide").order("name")),
      loadPeople(),
    ]);
    return { rules, roles, people };
  }, []);
  if (loading && !data) return <Loading />;
  if (error || !data) return <ErrorBox msg={error || ""} retry={reload} />;
  const roleName = Object.fromEntries(data.roles.map((r) => [r.id, r.name]));
  const who = (r: Rule) => r.approver_kind === "project_manager" ? "The project's manager" : r.approver_kind === "role" ? `Anyone with ${roleName[r.approver_role_id || ""]}` : personName(data.people[r.approver_user_id || ""]);
  const remove = async () => {
    if (!removing) return;
    try { await rpc("remove_approval_rule", { p_level: removing.level }); toast(`Level ${removing.level} removed`); setRemoving(null); reload(); }
    catch (e) { toast(errText(e), true); }
  };
  return (
    <div className="card">
      <div className="card-h"><h2>Approval levels</h2><div className="acts"><button className="btn sm pri" onClick={() => setEditing("new")}><Icon n="plus" />Add level</button></div></div>
      <div className="card-b" style={{ paddingBottom: 0 }}>
        <p className="muted" style={{ marginTop: 0 }}>A level applies when the PO total is at least its minimum. Approvals go in level order. Changes apply to POs submitted after you save; POs already in review keep their levels.</p>
      </div>
      {data.rules.length === 0 ? <Empty>No approval levels. POs can't be submitted until there is at least one.</Empty> : (
        <div className="tw"><table className="t">
          <thead><tr><th>Level</th><th className="r">Applies from</th><th>Approver</th><th><span className="sr">Actions</span></th></tr></thead>
          <tbody>{data.rules.map((r) => (
            <tr key={r.id}><td>L{r.level}</td><td className="r num">{money(r.min_amount)}</td><td>{who(r)}</td>
              <td className="r"><button className="btn sm" onClick={() => setEditing(r)}>Edit</button> <button className="btn sm danger" onClick={() => setRemoving(r)}>Remove</button></td></tr>))}</tbody>
        </table></div>)}
      {editing && <RuleForm rule={editing === "new" ? null : editing} roles={data.roles} people={Object.values(data.people).filter((p) => p.is_active)}
        nextLevel={Math.max(0, ...data.rules.map((r) => r.level)) + 1} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); reload(); }} />}
      {removing && <Modal title={`Remove level ${removing.level}?`} onClose={() => setRemoving(null)}
        footer={<><button className="btn" onClick={() => setRemoving(null)}>Cancel</button><button className="btn danger" onClick={remove}>Remove level</button></>}>
        <p className="muted" style={{ margin: 0 }}>POs submitted after this won't need this level. POs already in review are not changed.</p></Modal>}
    </div>
  );
}

function RuleForm({ rule, roles, people, nextLevel, onClose, onSaved }: {
  rule: Rule | null; roles: Role[]; people: Profile[]; nextLevel: number; onClose: () => void; onSaved: () => void;
}) {
  const toast = useToast();
  const [f, setF] = useState({ level: String(rule?.level ?? nextLevel), min: rule ? String(rule.min_amount) : "0", kind: rule?.approver_kind || "role",
    role: rule?.approver_role_id || "", user: rule?.approver_user_id || "" });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const save = async () => {
    const lv = Number(f.level);
    if (!Number.isInteger(lv) || lv < 1 || lv > 10) { setErr("Level must be a whole number from 1 to 10."); return; }
    if (toCents(f.min) === null) { setErr("Minimum must be a dollar amount."); return; }
    if (f.kind === "role" && !f.role) { setErr("Choose a role."); return; }
    if (f.kind === "user" && !f.user) { setErr("Choose a person."); return; }
    setBusy(true); setErr("");
    try {
      await rpc("save_approval_rule", { p_level: lv, p_min_amount: f.min.trim().replace(/,/g, "") || "0", p_kind: f.kind,
        p_role: f.kind === "role" ? f.role : null, p_user: f.kind === "user" ? f.user : null });
      toast(`Level ${lv} saved`); onSaved();
    } catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  };
  return (
    <Modal title={rule ? `Edit level ${rule.level}` : "Add approval level"} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn pri" disabled={busy} onClick={save}>{busy ? "Saving" : "Save level"}</button></>}>
      <div className="stack">
        <Field label="Level"><input className="inp num" value={f.level} disabled={Boolean(rule)} onChange={(e) => setF({ ...f, level: e.target.value })} /></Field>
        <Field label="Applies when the PO total is at least"><input className="inp r num" inputMode="decimal" value={f.min} onChange={(e) => setF({ ...f, min: e.target.value })} /></Field>
        <Field label="Approver"><select className="sel" style={{ width: "100%" }} value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>
          <option value="project_manager">The project's manager</option><option value="role">Anyone with a role</option><option value="user">A specific person</option></select></Field>
        {f.kind === "role" && <Field label="Role"><select className="sel" style={{ width: "100%" }} value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}>
          <option value="">Choose a role</option>{roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select></Field>}
        {f.kind === "user" && <Field label="Person"><select className="sel" style={{ width: "100%" }} value={f.user} onChange={(e) => setF({ ...f, user: e.target.value })}>
          <option value="">Choose a person</option>{people.map((p) => <option key={p.id} value={p.id}>{personName(p)}</option>)}</select></Field>}
      </div>
      {err && <div className="err" role="alert" style={{ marginTop: 14 }}>{err}</div>}
    </Modal>
  );
}

// ---------------- numbering ----------------
type Scheme = { id: string; template: string; scope: string; sequence_length: number; is_active: boolean; created_at: string };

function preview(template: string, len: number) {
  const now = new Date();
  return template.replace("{JOB}", "24-117").replace("{DEPT}", "OPS").replace("{YEAR}", String(now.getFullYear()))
    .replace("{YY}", String(now.getFullYear()).slice(2)).replace("{MONTH}", String(now.getMonth() + 1).padStart(2, "0")).replace("{SEQ}", "1".padStart(Math.min(Math.max(len, 1), 8), "0"));
}

function Numbering() {
  const toast = useToast();
  const { data, error, loading, reload } = useLoad(() => q<Scheme[]>(db.from("numbering_schemes").select("*").order("created_at", { ascending: false })), []);
  const [f, setF] = useState<{ template: string; scope: string; len: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  if (loading && !data) return <Loading />;
  if (error || !data) return <ErrorBox msg={error || ""} retry={reload} />;
  const active = data.find((s) => s.is_active);
  const form = f || { template: active?.template || "MCA-{JOB}-{SEQ}", scope: active?.scope || "job", len: String(active?.sequence_length || 4) };
  const save = async () => {
    setBusy(true); setErr("");
    try {
      await rpc("set_numbering_scheme", { p_template: form.template.trim(), p_scope: form.scope, p_sequence_length: Number(form.len) });
      toast("Numbering saved. New POs use it from now on."); setF(null); reload();
    } catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  };
  return (
    <div className="grid g2">
      <div className="card"><div className="card-h"><h2>PO number format</h2></div><div className="card-b stack">
        <Field label="Template" hint="Tokens: {JOB} {DEPT} {YEAR} {YY} {MONTH} {SEQ}. {SEQ} is required.">
          <input className="inp num" value={form.template} maxLength={80} onChange={(e) => setF({ ...form, template: e.target.value })} /></Field>
        <Field label="Counter runs per" hint="Job needs {JOB}. Year needs {YEAR} or {YY}.">
          <select className="sel" style={{ width: "100%" }} value={form.scope} onChange={(e) => setF({ ...form, scope: e.target.value })}>
            <option value="job">Job</option><option value="year">Year</option><option value="global">Whole company</option></select></Field>
        <Field label="Counter digits"><input className="inp num" value={form.len} onChange={(e) => setF({ ...form, len: e.target.value })} /></Field>
        <div className="callout blue" style={{ marginTop: 0 }}>Next number looks like <b className="num">&nbsp;{preview(form.template, Number(form.len) || 4)}</b></div>
        {err && <div className="err" role="alert">{err}</div>}
        <div><button className="btn pri" disabled={busy || !f} onClick={save}>{busy ? "Saving" : "Save format"}</button></div>
      </div></div>
      <div className="card"><div className="card-h"><h2>History</h2></div>
        <ul className="list">{data.map((s) => (
          <li key={s.id}><div style={{ flex: 1 }}><div className="t1 num">{s.template}</div><div className="t2">Per {s.scope}, {s.sequence_length} digits · {fdate(s.created_at)}</div></div>
            {s.is_active && <Badge s="active" text="In use" />}</li>))}</ul>
        <div className="card-b faint" style={{ fontSize: 12.5 }}>Numbers already given out never change and are never reused.</div>
      </div>
    </div>
  );
}

// ---------------- cost codes ----------------
function CostCodes() {
  const toast = useToast();
  const [editing, setEditing] = useState<CostCode | "new" | null>(null);
  const { data, error, loading, reload } = useLoad(() => q<CostCode[]>(db.from("cost_codes").select("*").order("sort_order").order("code")), []);
  const [f, setF] = useState({ code: "", name: "", sort: "0", active: true });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  if (loading && !data) return <Loading />;
  if (error || !data) return <ErrorBox msg={error || ""} retry={reload} />;
  const open = (c: CostCode | "new") => {
    setEditing(c); setErr("");
    setF(c === "new" ? { code: "", name: "", sort: String((data.at(-1)?.sort_order || 0) + 10), active: true } : { code: c.code, name: c.name, sort: String(c.sort_order), active: c.is_active });
  };
  const save = async () => {
    setBusy(true); setErr("");
    try {
      await rpc("save_cost_code", { p_id: editing === "new" ? null : editing!.id, p_code: f.code.trim(), p_name: f.name.trim(), p_sort: Number(f.sort) || 0, p_active: f.active });
      toast("Cost code saved"); setEditing(null); reload();
    } catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  };
  return (
    <div className="card">
      <div className="card-h"><h2>Cost codes</h2><div className="acts"><button className="btn sm pri" onClick={() => open("new")}><Icon n="plus" />Add cost code</button></div></div>
      <div className="tw"><table className="t">
        <thead><tr><th>Code</th><th>Name</th><th className="r">Order</th><th>Status</th><th><span className="sr">Actions</span></th></tr></thead>
        <tbody>{data.map((c) => (
          <tr key={c.id}><td className="num">{c.code}</td><td>{c.name}</td><td className="r num">{c.sort_order}</td>
            <td>{c.is_active ? <Badge s="active" /> : <Badge s="cancelled" text="Inactive" />}</td>
            <td className="r"><button className="btn sm" onClick={() => open(c)}>Edit</button></td></tr>))}</tbody>
      </table></div>
      {editing && <Modal title={editing === "new" ? "Add cost code" : `Edit ${editing.code}`} onClose={() => setEditing(null)}
        footer={<><button className="btn" onClick={() => setEditing(null)}>Cancel</button><button className="btn pri" disabled={busy} onClick={save}>{busy ? "Saving" : "Save"}</button></>}>
        <div className="stack">
          <Field label="Code" req><input className="inp num" value={f.code} maxLength={20} onChange={(e) => setF({ ...f, code: e.target.value })} /></Field>
          <Field label="Name" req><input className="inp" value={f.name} maxLength={80} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
          <Field label="Sort order"><input className="inp num" value={f.sort} onChange={(e) => setF({ ...f, sort: e.target.value })} /></Field>
          <label className="check"><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> Active. Inactive codes stay on old POs but can't be picked.</label>
        </div>
        {err && <div className="err" role="alert" style={{ marginTop: 14 }}>{err}</div>}
      </Modal>}
    </div>
  );
}

// ---------------- company details for the PO PDF ----------------
function Company() {
  const toast = useToast();
  const [f, setF] = useState<{ name: string; address: string; phone: string; email: string; terms: string; woTerms: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const { error, loading, reload } = useLoad(async () => {
    const rows = await q<{ key: string; value: unknown }[]>(db.from("app_settings").select("key,value").in("key", ["company", "po_terms", "work_order_terms"]));
    const c = (rows.find((r) => r.key === "company")?.value || {}) as Record<string, string>;
    setF({ name: c.name || "", address: c.address || "", phone: c.phone || "", email: c.email || "",
      terms: String(rows.find((r) => r.key === "po_terms")?.value ?? ""), woTerms: String(rows.find((r) => r.key === "work_order_terms")?.value ?? "") });
    return true;
  }, []);
  if (loading && !f) return <Loading />;
  if (error || !f) return <ErrorBox msg={error || ""} retry={reload} />;
  const save = async () => {
    setBusy(true); setErr("");
    try {
      await rpc("save_company_settings", { p_company: { name: f.name, address: f.address, phone: f.phone, email: f.email }, p_terms: f.terms });
      await rpc("save_work_order_terms", { p_terms: f.woTerms });
      toast("Company details saved");
    } catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  };
  return (
    <div className="card">
      <div className="card-h"><h2>Company details on PO and work order PDFs</h2></div>
      <div className="card-b">
        <p className="faint" style={{ marginTop: 0, fontSize: 12.5 }}>Printed at the top of every PO PDF. A PDF already stored for a revision keeps what it was made with.</p>
        <div className="fg" style={{ gridTemplateColumns: "repeat(2,minmax(0,1fr))" }}>
          <Field label="Company name" req><input className="inp" maxLength={200} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
          <Field label="Phone"><input className="inp" maxLength={60} value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
          <Field label="Address"><textarea className="inp" rows={3} maxLength={500} value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} /></Field>
          <Field label="Email"><input className="inp" type="email" maxLength={200} value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
          <Field label="Terms and conditions" className="span2"><textarea className="inp" rows={8} maxLength={20000} value={f.terms}
            onChange={(e) => setF({ ...f, terms: e.target.value })} placeholder="Printed at the end of every PO PDF" /></Field>
          <Field label="Work order terms and conditions" className="span2" hint="Shown to the subcontractor on the signing page and printed on the signed work order. A work order already sent keeps the terms it was sent with.">
            <textarea className="inp" rows={8} maxLength={20000} value={f.woTerms} onChange={(e) => setF({ ...f, woTerms: e.target.value })} /></Field>
        </div>
        {err && <div className="err" role="alert" style={{ marginTop: 12 }}>{err}</div>}
        <div style={{ marginTop: 14, display: "flex", justifyContent: "flex-end" }}>
          <button className="btn pri" disabled={busy || f.name.trim().length < 2} onClick={save}>{busy ? "Saving" : "Save"}</button></div>
      </div>
    </div>
  );
}
