import { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Shell } from "../components/Shell";
import { Empty, ErrorBox, Loading, useToast } from "../components/ui";
import { db, q, useLoad } from "../lib/data";
import { fdatetime } from "../lib/format";
import { errText, rpc } from "../lib/supabase";

type Note = { id: string; type: string; title: string; body: string | null; link: string | null; is_read: boolean; created_at: string };

// Kept in step with public.notification_category in the database.
const CATEGORIES: { k: string; l: string; about: string; types: string[]; locked?: boolean }[] = [
  { k: "approvals", l: "Approvals", locked: true, types: ["po_approval_assigned", "budget_adjustment", "approval_reminder"],
    about: "A PO or budget adjustment needs your decision, and a reminder when a PO has waited {appr} days. These can't be turned off." },
  { k: "my_pos", l: "Your POs", types: ["po_approve", "po_reject", "po_revision", "po_issued", "po_receipt", "po_return", "delivery_overdue"],
    about: "POs you requested: approved, rejected, sent back, issued, received, returned, or past the required date." },
  { k: "budgets", l: "Budgets", types: ["budget_alert", "budget_locked", "budget_adjustment_decided"],
    about: "Cost codes reaching 75%, 90% and 100% of budget, a budget locked, and your budget adjustments decided." },
  { k: "invoices", l: "Invoices and payables", types: ["invoice_hold", "invoice_decided", "payables_due"],
    about: "Invoices put on hold or decided, and a summary when approved invoices are due within {due} days or past due." },
  { k: "reconciliation", l: "Reconciliation", types: ["reconciliation"], about: "A PO that doesn't add up." },
  { k: "vendors", l: "Vendor insurance and licenses", types: ["vendor_expiry"], about: "{warn} days before a vendor's insurance or license expires, and when it has." },
  { k: "other", l: "Other", types: [], about: "Anything not covered above." },
];
const catOf = (t: string) => CATEGORIES.find((c) => c.types.includes(t))?.k || "other";
const PAGE = 50;

export function NotificationsPage() {
  const [sp, setSp] = useSearchParams();
  const tab = sp.get("tab") === "settings" ? "settings" : sp.get("tab") === "unread" ? "unread" : "all";
  return (
    <Shell crumbs={[["Notifications"]]}>
      <div className="ph"><div><h1>Notifications</h1><p>What needs you, and what changed on your work. Reminders go out each morning at 7.</p></div></div>
      <div className="tabs">{([["all", "All"], ["unread", "Unread"], ["settings", "Settings"]] as const).map(([k, l]) =>
        <a key={k} href={`?tab=${k}`} className={tab === k ? "on" : ""} onClick={(e) => { e.preventDefault(); setSp(k === "all" ? {} : { tab: k }); }}>{l}</a>)}</div>
      {tab === "settings" ? <Settings /> : <List unread={tab === "unread"} />}
    </Shell>
  );
}

function List({ unread }: { unread: boolean }) {
  const nav = useNavigate();
  const toast = useToast();
  const [cat, setCat] = useState("");
  const [limit, setLimit] = useState(PAGE);
  const types = CATEGORIES.find((c) => c.k === cat)?.types;
  const { data, error, loading, reload, setData } = useLoad(async () => {
    let qb = db.from("notifications").select("id,type,title,body,link,is_read,created_at").order("created_at", { ascending: false }).limit(limit + 1);
    if (unread) qb = qb.eq("is_read", false);
    if (cat === "other") qb = qb.not("type", "in", `(${CATEGORIES.flatMap((c) => c.types).join(",")})`);
    else if (types) qb = qb.in("type", types);
    return q<Note[]>(qb);
  }, [unread, cat, limit]);
  const changed = () => window.dispatchEvent(new Event("notifications-changed"));
  const markRead = async (ids: string[]) => {
    try {
      await rpc("mark_notifications_read", { p_ids: ids });
      setData((cur) => cur && (unread ? cur.filter((n) => !ids.includes(n.id)) : cur.map((n) => ids.includes(n.id) ? { ...n, is_read: true } : n)));
      changed();
    } catch (e) { toast(errText(e)); }
  };
  const markAll = async () => {
    try { const n = await rpc<number>("mark_all_notifications_read"); toast(n ? `${n} marked read` : "Nothing unread"); changed(); reload(); }
    catch (e) { toast(errText(e)); }
  };
  const rows = (data || []).slice(0, limit);
  const anyUnread = rows.some((n) => !n.is_read);

  return <>
    <div className="rpt-filters">
      <select className="sel" aria-label="Kind" value={cat} onChange={(e) => { setCat(e.target.value); setLimit(PAGE); }}>
        <option value="">Every kind</option>{CATEGORIES.map((c) => <option key={c.k} value={c.k}>{c.l}</option>)}</select>
      <div style={{ marginLeft: "auto" }} />
      {anyUnread && <button className="btn" onClick={markAll}>Mark all read</button>}
    </div>
    {error ? <ErrorBox msg={error} retry={reload} /> : !data ? <Loading /> :
      <div className="card" style={{ opacity: loading ? 0.55 : 1 }}>
        {rows.length === 0 ? <Empty>{unread ? "You're all caught up." : "No notifications yet."}</Empty> :
          <ul className="nlist" style={{ listStyle: "none", margin: 0, padding: 0 }}>{rows.map((n) => (
            <li key={n.id} className={n.is_read ? "" : "unread"}>
              <span className={`ndot ${n.is_read ? "off" : ""}`} aria-label={n.is_read ? undefined : "Unread"} />
              <div className="nmain">
                {n.link ? <a href={n.link} onClick={(e) => { e.preventDefault(); if (!n.is_read) markRead([n.id]); nav(n.link!); }}>{n.title}</a> : <div className="t1">{n.title}</div>}
                {n.body && <div className="muted" style={{ fontSize: 13, marginTop: 2 }}>{n.body}</div>}
                <div className="faint" style={{ fontSize: 12, marginTop: 4 }}>{CATEGORIES.find((c) => c.k === catOf(n.type))?.l} · {fdatetime(n.created_at)}</div>
              </div>
              <div className="nacts">{!n.is_read && <button className="btn sm ghost" onClick={() => markRead([n.id])}>Mark read</button>}</div>
            </li>))}</ul>}
        {data.length > limit && <div style={{ padding: 12, textAlign: "center", borderTop: "1px solid var(--border)" }}>
          <button className="btn sm" onClick={() => setLimit(limit + PAGE)}>Show more</button></div>}
      </div>}
  </>;
}

function Settings() {
  const toast = useToast();
  const { data, error, reload, setData } = useLoad(() => q<{ category: string; in_app: boolean }[]>(db.from("notification_prefs").select("category,in_app")), []);
  const days = useLoad(async () => {
    const rows = await q<{ key: string; value: unknown }[]>(db.from("app_settings").select("key,value")
      .in("key", ["approval_reminder_days", "payables_due_soon_days", "vendor_expiry_warn_days"]));
    const v = (k: string, d: number) => String(rows.find((r) => r.key === k)?.value ?? d);
    return { appr: v("approval_reminder_days", 2), due: v("payables_due_soon_days", 7), warn: v("vendor_expiry_warn_days", 30) };
  }, []).data || { appr: "2", due: "7", warn: "30" };
  const about = (t: string) => t.replace("{appr}", days.appr).replace("{due}", days.due).replace("{warn}", days.warn);
  const [busy, setBusy] = useState("");
  const on = (k: string) => data?.find((p) => p.category === k)?.in_app ?? true;
  const set = async (k: string, v: boolean) => {
    const put = (x: boolean) => setData((cur) => [...(cur || []).filter((p) => p.category !== k), { category: k, in_app: x }]);
    setBusy(k); put(v);
    try {
      await rpc("set_notification_pref", { p_category: k, p_in_app: v });
      toast(v ? "Turned on" : "Turned off");
    } catch (e) { put(!v); toast(errText(e)); } finally { setBusy(""); }
  };
  if (error) return <ErrorBox msg={error} retry={reload} />;
  if (!data) return <Loading />;
  return <>
    <div className="card">
      <div className="card-h"><h3>What you're told about</h3></div>
      {CATEGORIES.map((c) => (
        <div key={c.k} className="pref">
          <div className="pmain"><b style={{ fontWeight: 600 }}>{c.l}</b><div className="muted" style={{ fontSize: 13, marginTop: 2 }}>{about(c.about)}</div></div>
          <label className="check" style={{ whiteSpace: "nowrap" }}>
            <input type="checkbox" aria-label={c.l} checked={c.locked ? true : on(c.k)} disabled={c.locked || busy === c.k}
              onChange={(e) => set(c.k, e.target.checked)} /> {c.locked ? "Always on" : on(c.k) ? "On" : "Off"}</label>
        </div>))}
    </div>
    <p className="faint" style={{ fontSize: 12.5, marginTop: 12 }}>
      Turning a kind off stops new ones, including email copies once email is set up. Approvals and budget adjustments waiting for you also show
      on <Link to="/approvals">Approvals</Link>.</p>
  </>;
}
