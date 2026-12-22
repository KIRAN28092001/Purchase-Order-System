import { useRef, useState } from "react";
import { db, q, useLoad, type CostCode } from "../lib/data";
import { fdate, fdatetime } from "../lib/format";
import { centsOf, fmtCents, money, toCents } from "../lib/money";
import { errText, rpc } from "../lib/supabase";
import { Badge, ErrorBox, Field, Icon, Loading, Meter, Modal, useToast } from "./ui";

export type BudgetRow = {
  project_id: string; cost_code_id: string | null; code: string | null; name: string;
  original_amount: number; adjustment_amount: number; budget_amount: number; committed_amount: number;
  pending_amount: number; received_amount: number; remaining_amount: number; used_percent: number | null;
  invoiced_amount: number;
};
type AdjLine = { cost_code_id: string; code: string; name: string; amount: number };
type Adjustment = {
  id: string; number: string; reason: string; status: string; requested_by: string; requested_by_name: string;
  requested_at: string; decided_by_name: string | null; decided_at: string | null; decision_comment: string | null;
  total: number; lines: AdjLine[]; mine: boolean;
};
type Info = {
  locked_at: string | null; locked_by: string | null; can_draft: boolean; can_lock: boolean;
  can_request: boolean; can_decide: boolean; adjustments: Adjustment[];
};
type Impact = {
  cost_code_id: string | null; code: string | null; name: string; po_amount: number; change_amount: number;
  budget_amount: number; committed_amount: number; pending_amount: number; remaining_now: number;
  remaining_after: number; budgeted: boolean;
};

/** "-12.50" -> -1250n. Null if not an amount with up to 2 decimals. */
function signedCents(raw: string): bigint | null {
  const s = raw.trim().replace(/,/g, "");
  const neg = s.startsWith("-");
  const c = toCents(neg ? s.slice(1) : s.replace(/^\+/, ""));
  if (c === null || s === "" || s === "-") return null;
  return neg ? -c : c;
}
const codeLabel = (r: { code: string | null; name: string }) => (r.code ? `${r.code} ${r.name}` : r.name);
const sum = (rows: BudgetRow[], k: keyof BudgetRow) => rows.reduce((a, r) => a + centsOf(r[k] as number), 0n);

/** Budget by cost code on the project page. Renders nothing for users without finance.view. */
export function BudgetCard({ projectId, jobNumber, onChanged }: { projectId: string; jobNumber: string; onChanged?: () => void }) {
  const [dialog, setDialog] = useState<"draft" | "lock" | "adjust" | null>(null);
  const { data, error, loading, reload } = useLoad(async () => {
    const info = await rpc<Info | null>("project_budget_info", { p_project: projectId });
    if (!info) return null;
    const [rows, codes] = await Promise.all([
      rpc<BudgetRow[]>("budget_summary", { p_project: projectId }),
      q<CostCode[]>(db.from("cost_codes").select("*").order("sort_order").order("code")),
    ]);
    return { info, rows, codes };
  }, [projectId]);
  const done = () => { setDialog(null); reload(); onChanged?.(); };

  if (loading && !data) return <div className="card"><Loading /></div>;
  if (error) return <div className="card card-b"><ErrorBox msg={error} retry={reload} /></div>;
  if (!data) return null;
  const { info, rows, codes } = data;
  const budget = sum(rows, "budget_amount"), committed = sum(rows, "committed_amount");
  const pending = sum(rows, "pending_amount"), received = sum(rows, "received_amount");
  const invoiced = sum(rows, "invoiced_amount");
  const pct = (b: bigint, c: bigint) => (b > 0n ? Number((c * 10000n) / b) / 10000 : 0);

  return (
    <div className="card">
      <div className="card-h">
        <h2>Budget {info.locked_at ? <Badge s="approved" text="Locked" /> : <Badge s="draft" text="Draft" />}</h2>
        <div className="acts">
          {info.can_draft && <button className="btn sm" onClick={() => setDialog("draft")}>{rows.some((r) => Number(r.original_amount)) ? "Edit draft" : "Set budget"}</button>}
          {info.can_lock && <button className="btn sm pri" onClick={() => setDialog("lock")}>Lock budget</button>}
          {info.can_request && <button className="btn sm pri" onClick={() => setDialog("adjust")}><Icon n="plus" />Request adjustment</button>}
        </div>
      </div>
      {rows.length === 0 ? (
        <div className="empty">No budget yet.{info.can_draft ? " Set amounts by cost code, then lock it as the baseline." : ""}</div>
      ) : (
        <div className="tw"><table className="t cards tight">
          <thead><tr><th>Cost code</th><th className="r">Budget</th><th className="r">Committed</th><th className="r">Pending</th><th className="r">Received</th><th className="r">Invoiced</th><th className="r">Remaining</th><th style={{ width: 150 }}>Used</th></tr></thead>
          <tbody>{rows.map((r) => {
            const b = centsOf(r.budget_amount), rem = centsOf(r.remaining_amount);
            return (
              <tr key={r.cost_code_id || "none"}>
                <td data-l="Cost code" className="desc">{codeLabel(r)}
                  {Number(r.adjustment_amount) !== 0 && <div className="faint" style={{ fontSize: 12 }}>{money(r.original_amount)} original, {Number(r.adjustment_amount) > 0 ? "+" : ""}{money(r.adjustment_amount)} adjusted</div>}</td>
                <td data-l="Budget" className="r num">{money(r.budget_amount, false)}</td>
                <td data-l="Committed" className="r num">{money(r.committed_amount, false)}</td>
                <td data-l="Pending" className="r num">{Number(r.pending_amount) ? money(r.pending_amount, false) : ""}</td>
                <td data-l="Received" className="r num">{Number(r.received_amount) ? money(r.received_amount, false) : ""}</td>
                <td data-l="Invoiced" className="r num">{Number(r.invoiced_amount) ? money(r.invoiced_amount, false) : ""}</td>
                <td data-l="Remaining" className="r num" style={rem < 0n ? { color: "var(--red)", fontWeight: 600 } : undefined}>{fmtCents(rem, false)}</td>
                <td data-l="Used">{b > 0n ? <Meter pct={pct(b, centsOf(r.committed_amount))} />
                  : Number(r.committed_amount) > 0 ? <Badge s="rejected" text="No budget" /> : <span className="faint">None</span>}</td>
              </tr>);
          })}</tbody>
          <tfoot><tr>
            <td data-l="">Total</td>
            <td data-l="Budget" className="r num">{fmtCents(budget, false)}</td>
            <td data-l="Committed" className="r num">{fmtCents(committed, false)}</td>
            <td data-l="Pending" className="r num">{pending ? fmtCents(pending, false) : ""}</td>
            <td data-l="Received" className="r num">{received ? fmtCents(received, false) : ""}</td>
            <td data-l="Invoiced" className="r num">{invoiced ? fmtCents(invoiced, false) : ""}</td>
            <td data-l="Remaining" className="r num" style={budget - committed < 0n ? { color: "var(--red)" } : undefined}>{fmtCents(budget - committed, false)}</td>
            <td data-l="Used">{budget > 0n && <Meter pct={pct(budget, committed)} />}</td>
          </tr></tfoot>
        </table></div>
      )}
      <div className="card-b faint" style={{ fontSize: 12.5, paddingTop: 10 }}>
        {info.locked_at ? `Locked ${fdate(info.locked_at)}${info.locked_by ? ` by ${info.locked_by}` : ""}. Changes go through budget adjustments.`
          : "Draft budget. It counts once it is locked as the baseline."} Committed is approved POs. Pending is POs and change orders in review, counted by how much they change. Invoiced is vendor invoices less credit notes.
      </div>
      {info.adjustments.length > 0 && <Adjustments list={info.adjustments} canDecide={info.can_decide} onChanged={done} />}
      {dialog === "draft" && <DraftModal projectId={projectId} jobNumber={jobNumber} rows={rows} codes={codes} onClose={() => setDialog(null)} onDone={done} />}
      {dialog === "lock" && <LockModal projectId={projectId} jobNumber={jobNumber} total={budget} onClose={() => setDialog(null)} onDone={done} />}
      {dialog === "adjust" && <AdjustModal projectId={projectId} jobNumber={jobNumber} rows={rows} codes={codes} onClose={() => setDialog(null)} onDone={done} />}
    </div>
  );
}

function Adjustments({ list, canDecide, onChanged }: { list: Adjustment[]; canDecide: boolean; onChanged: () => void }) {
  const toast = useToast();
  const [deciding, setDeciding] = useState<{ a: Adjustment; d: "approve" | "reject" } | null>(null);
  const cancel = async (a: Adjustment) => {
    try { await rpc("cancel_budget_adjustment", { p_id: a.id }); toast(`${a.number} cancelled`); onChanged(); }
    catch (e) { toast(errText(e), true); }
  };
  return (
    <>
      <div className="card-h" style={{ borderTop: "1px solid var(--border)" }}><h2>Budget adjustments</h2></div>
      <ul className="list rlist">{list.map((a) => (
        <li key={a.id} style={{ alignItems: "flex-start", opacity: ["cancelled", "rejected"].includes(a.status) ? 0.7 : 1 }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="t1"><span className="num">{a.number}</span> · {Number(a.total) > 0 ? "+" : ""}{money(a.total)} · {a.requested_by_name}, {fdate(a.requested_at)}</div>
            <div className="t2">{a.lines.map((l) => `${l.code} ${Number(l.amount) > 0 ? "+" : ""}${money(l.amount)}`).join(", ")}</div>
            <div className="t2" style={{ whiteSpace: "pre-line" }}>{a.reason}</div>
            {a.decided_at && a.status !== "cancelled" && <div className="t2">{a.status === "approved" ? "Approved" : "Rejected"} by {a.decided_by_name}, {fdatetime(a.decided_at)}{a.decision_comment ? `: "${a.decision_comment}"` : ""}</div>}
          </div>
          <Badge s={a.status === "requested" ? "under_review" : a.status} text={a.status === "requested" ? "Requested" : undefined} />
          {a.status === "requested" && canDecide && !a.mine && <>
            <button className="btn sm" onClick={() => setDeciding({ a, d: "reject" })}>Reject</button>
            <button className="btn sm pri" onClick={() => setDeciding({ a, d: "approve" })}>Approve</button></>}
          {a.status === "requested" && (a.mine || canDecide) && <button className="btn sm ghost" onClick={() => cancel(a)}>Cancel</button>}
        </li>))}</ul>
      {deciding && <DecideModal a={deciding.a} d={deciding.d} onClose={() => setDeciding(null)} onDone={() => { setDeciding(null); onChanged(); }} />}
    </>
  );
}

function DecideModal({ a, d, onClose, onDone }: { a: Adjustment; d: "approve" | "reject"; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const run = async () => {
    setBusy(true); setErr("");
    try {
      await rpc("decide_budget_adjustment", { p_id: a.id, p_decision: d, p_comment: text.trim() || null });
      toast(`${a.number} ${d === "approve" ? "approved" : "rejected"}`); onDone();
    } catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  };
  return (
    <Modal title={`${d === "approve" ? "Approve" : "Reject"} ${a.number}?`} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Cancel</button>
        <button className={`btn ${d === "reject" ? "danger" : "pri"}`} disabled={busy || (d === "reject" && !text.trim())} onClick={run}>{busy ? "Working" : d === "approve" ? "Approve" : "Reject"}</button></>}>
      <p className="muted" style={{ marginTop: 0 }}>{a.lines.map((l) => `${l.code} ${l.name}: ${Number(l.amount) > 0 ? "+" : ""}${money(l.amount)}`).join("; ")}.</p>
      <Field label={d === "reject" ? "Reason for rejecting" : "Comment"} req={d === "reject"}>
        <textarea className="inp" maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} autoFocus /></Field>
      {err && <div className="err" role="alert" style={{ marginTop: 12 }}>{err}</div>}
    </Modal>
  );
}

function DraftModal({ projectId, jobNumber, rows, codes, onClose, onDone }: {
  projectId: string; jobNumber: string; rows: BudgetRow[]; codes: CostCode[]; onClose: () => void; onDone: () => void;
}) {
  const toast = useToast();
  const [amt, setAmt] = useState<Record<string, string>>(() => Object.fromEntries(rows
    .filter((r) => r.cost_code_id && Number(r.original_amount)).map((r) => [r.cost_code_id!, String(r.original_amount)])));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const shown = codes.filter((c) => c.is_active || amt[c.id]);
  let total = 0n, bad = "";
  for (const c of shown) {
    const v = (amt[c.id] || "").trim();
    if (!v) continue;
    const cents = toCents(v);
    if (cents === null) bad ||= `${c.code}: enter a dollar amount with up to 2 decimals.`;
    else total += cents;
  }
  const save = async () => {
    if (bad) { setErr(bad); return; }
    setBusy(true); setErr("");
    try {
      await rpc("set_budget_lines", { p_project: projectId, p_lines: shown.filter((c) => (amt[c.id] || "").trim() !== "")
        .map((c) => ({ cost_code_id: c.id, amount: amt[c.id].replace(/,/g, "").trim() })) });
      toast("Budget saved"); onDone();
    } catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  };
  return (
    <Modal title={`Budget for ${jobNumber}`} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn pri" disabled={busy} onClick={save}>{busy ? "Saving" : "Save draft"}</button></>}>
      <p className="muted" style={{ marginTop: 0 }}>Enter the budget for each cost code. Leave a cost code blank if it has no budget. You can change this until the budget is locked.</p>
      <div className="tw"><table className="t">
        <thead><tr><th>Cost code</th><th className="r" style={{ width: 170 }}>Budget</th></tr></thead>
        <tbody>{shown.map((c) => (
          <tr key={c.id}><td>{c.code} {c.name}</td>
            <td className="r"><input className="inp r num" inputMode="decimal" aria-label={`${c.code} budget`} placeholder="0.00"
              value={amt[c.id] || ""} onChange={(e) => setAmt({ ...amt, [c.id]: e.target.value })} /></td></tr>))}</tbody>
        <tfoot><tr><td>Total</td><td className="r num">{fmtCents(total)}</td></tr></tfoot>
      </table></div>
      {err && <div className="err" role="alert" style={{ marginTop: 12 }}>{err}</div>}
    </Modal>
  );
}

function LockModal({ projectId, jobNumber, total, onClose, onDone }: {
  projectId: string; jobNumber: string; total: bigint; onClose: () => void; onDone: () => void;
}) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const run = async () => {
    setBusy(true); setErr("");
    try { await rpc("lock_budget", { p_project: projectId }); toast("Budget locked"); onDone(); }
    catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  };
  return (
    <Modal title={`Lock the ${jobNumber} budget?`} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn pri" disabled={busy} onClick={run}>{busy ? "Locking" : `Lock at ${fmtCents(total, false)}`}</button></>}>
      <p className="muted" style={{ marginTop: 0 }}>This sets the baseline. After locking, the budget only changes through approved budget adjustments, and alerts start when spending passes the thresholds.</p>
      {err && <div className="err" role="alert" style={{ marginTop: 12 }}>{err}</div>}
    </Modal>
  );
}

function AdjustModal({ projectId, jobNumber, rows, codes, onClose, onDone }: {
  projectId: string; jobNumber: string; rows: BudgetRow[]; codes: CostCode[]; onClose: () => void; onDone: () => void;
}) {
  const toast = useToast();
  const key = useRef(crypto.randomUUID());
  const [lines, setLines] = useState([{ cc: "", amt: "" }, { cc: "", amt: "" }]);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const byCode = Object.fromEntries(rows.map((r) => [r.cost_code_id || "", r]));
  const set = (i: number, k: "cc" | "amt", v: string) => setLines(lines.map((l, j) => (j === i ? { ...l, [k]: v } : l)));
  const used = lines.filter((l) => l.cc || l.amt.trim());
  let net = 0n;
  for (const l of used) net += signedCents(l.amt) ?? 0n;

  const save = async () => {
    if (used.length === 0) { setErr("Enter an amount on at least one cost code."); return; }
    const seen = new Set<string>();
    for (const [i, l] of used.entries()) {
      const c = signedCents(l.amt);
      if (!l.cc) { setErr(`Row ${i + 1}: choose a cost code.`); return; }
      if (seen.has(l.cc)) { setErr("Each cost code can appear only once."); return; }
      seen.add(l.cc);
      if (c === null || c === 0n) { setErr(`Row ${i + 1}: enter an amount other than zero, like 500 or -250.00.`); return; }
    }
    if (reason.trim().length < 2) { setErr("Give a reason for the adjustment."); return; }
    setBusy(true); setErr("");
    try {
      const r = await rpc<{ number: string }>("request_budget_adjustment", {
        p_client_key: key.current, p_project: projectId, p_reason: reason.trim(),
        p_lines: used.map((l) => ({ cost_code_id: l.cc, amount: l.amt.replace(/,/g, "").trim() })) });
      toast(`${r.number} requested`); onDone();
    } catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  };
  return (
    <Modal title={`Budget adjustment on ${jobNumber}`} onClose={onClose} wide
      footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn pri" disabled={busy} onClick={save}>{busy ? "Sending" : "Request adjustment"}</button></>}>
      <p className="muted" style={{ marginTop: 0 }}>Use a positive amount to add budget and a negative amount to take it away. To move money between cost codes, enter both sides. Someone with budget rights, other than you, approves it.</p>
      <div className="tw"><table className="t">
        <thead><tr><th>Cost code</th><th className="r">Budget now</th><th className="r" style={{ width: 160 }}>Change</th><th className="r">Budget after</th><th style={{ width: 40 }}><span className="sr">Remove</span></th></tr></thead>
        <tbody>{lines.map((l, i) => {
          const now = centsOf(byCode[l.cc]?.budget_amount), c = signedCents(l.amt);
          return (
            <tr key={i}>
              <td><select className="sel" style={{ width: "100%" }} aria-label={`Row ${i + 1} cost code`} value={l.cc} onChange={(e) => set(i, "cc", e.target.value)}>
                <option value="">Choose</option>{codes.filter((c) => c.is_active || c.id === l.cc).map((c) => <option key={c.id} value={c.id}>{c.code} {c.name}</option>)}</select></td>
              <td className="r num">{l.cc ? fmtCents(now) : ""}</td>
              <td className="r"><input className="inp r num" inputMode="decimal" aria-label={`Row ${i + 1} change`} placeholder="0.00" value={l.amt} onChange={(e) => set(i, "amt", e.target.value)} /></td>
              <td className="r num" style={l.cc && c !== null && now + c < 0n ? { color: "var(--red)" } : undefined}>{l.cc && c !== null ? fmtCents(now + c) : ""}</td>
              <td>{lines.length > 1 && <button className="btn sm ghost" aria-label={`Remove row ${i + 1}`} onClick={() => setLines(lines.filter((_, j) => j !== i))}><Icon n="x" /></button>}</td>
            </tr>);
        })}</tbody>
        <tfoot><tr><td><button className="btn sm ghost" onClick={() => setLines([...lines, { cc: "", amt: "" }])}><Icon n="plus" />Add a cost code</button></td>
          <td className="r">Net change</td><td className="r num">{net > 0n ? "+" : ""}{fmtCents(net)}</td><td /><td /></tr></tfoot>
      </table></div>
      <Field label="Reason" req><textarea className="inp" maxLength={2000} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Change order 4 adds two spa jets" /></Field>
      {err && <div className="err" role="alert" style={{ marginTop: 12 }}>{err}</div>}
    </Modal>
  );
}

/** What a PO does to its project's budget, on the PO page. Renders nothing without finance.view. */
export function PoBudgetCard({ poId, reloadKey }: { poId: string; reloadKey?: unknown }) {
  const { data, error } = useLoad(() => rpc<Impact[]>("po_budget_impact", { p_po: poId }), [poId, reloadKey]);
  if (error) return <div className="card card-b"><ErrorBox msg={error} /></div>;
  if (!data || data.length === 0) return null;
  const pending = data.some((r) => Number(r.change_amount) !== 0);
  const over = data.filter((r) => (pending ? Number(r.change_amount) > 0 : Number(r.po_amount) > 0)
    && (centsOf(r.remaining_after) < 0n || !r.budgeted));
  return (
    <div className="card">
      <div className="card-h"><h2>Budget check</h2>{over.length > 0 ? <Badge s="rejected" text="Over budget" /> : <Badge s="approved" text="Within budget" />}</div>
      <ul className="list">{data.map((r) => {
        const after = centsOf(r.remaining_after), b = centsOf(r.budget_amount);
        const usedAfter = b > 0n ? Number(((centsOf(r.committed_amount) + centsOf(r.change_amount)) * 10000n) / b) / 10000 : 0;
        return (
          <li key={r.cost_code_id || "none"} style={{ display: "block" }}>
            <div className="t1" style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
              <span>{codeLabel(r)}</span>
              <span className="num">{pending ? `${Number(r.change_amount) > 0 ? "+" : ""}${money(r.change_amount)}` : money(r.po_amount)}</span>
            </div>
            {r.budgeted ? <>
              <div style={{ margin: "6px 0 2px" }}><Meter pct={usedAfter} /></div>
              <div className="t2" style={after < 0n ? { color: "var(--red)" } : undefined}>
                {pending ? `${fmtCents(after)} left after this ${Number(r.po_amount) ? "change" : "PO"}` : `${fmtCents(after)} left`} of {fmtCents(b)}</div>
            </> : <div className="t2" style={{ color: "var(--red)" }}>No budget on this cost code</div>}
          </li>);
      })}</ul>
      <div className="card-b faint" style={{ fontSize: 12.5, paddingTop: 0 }}>
        {over.length > 0 ? "This is a warning only. Approval isn't blocked." : pending ? "Counts this PO's change against committed spending." : "This PO's committed amounts by cost code."}
      </div>
    </div>
  );
}
