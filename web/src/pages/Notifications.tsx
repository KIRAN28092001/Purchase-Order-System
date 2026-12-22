import { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Shell } from "../components/Shell";
import { Empty, ErrorBox, Loading, useToast } from "../components/ui";
import { useAuth } from "../lib/auth";
import { db, q, useLoad } from "../lib/data";
import { fdatetime } from "../lib/format";
import { errText, rpc } from "../lib/supabase";

type Note = { id: string; type: string; title: string; body: string | null; link: string | null; is_read: boolean; created_at: string };

// Kept in step with public.notification_category in the database.
const CATEGORIES: { k: string; l: string; about: string; types: string[]; locked?: boolean }[] = [
  { k: "approvals", l: "Approvals", locked: true, types: ["po_approval_assigned", "budget_adjustment", "approval_reminder"],
    about: "A PO or budget adjustment needs your decision, and a reminder when a PO has waited {appr} days. These always show in the app." },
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
              <span className={`ndot ${n.is_read ? "off" : ""}`} {...(n.is_read ? { "aria-hidden": true } : { role: "img", "aria-label": "Unread" })} />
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

type Pref = { category: string; in_app: boolean; email: boolean };
type MailStatus = { enabled: boolean; waiting: number; sent_24h: number; failed_7d: number; last_sent: string | null; last_error: string | null };
// Kinds where at least one notification sends an email copy (see the notify calls in the migrations).
const EMAILS = new Set(["approvals", "my_pos", "budgets", "invoices", "vendors"]);

function Settings() {
  const toast = useToast();
  const { can } = useAuth();
  const { data, error, reload, setData } = useLoad(() => q<Pref[]>(db.from("notification_prefs").select("category,in_app,email")), []);
  const mail = useLoad(async () => (can("settings.manage") ? rpc<MailStatus>("notification_email_status") : null), []).data;
  const days = useLoad(async () => {
    const rows = await q<{ key: string; value: unknown }[]>(db.from("app_settings").select("key,value")
      .in("key", ["approval_reminder_days", "payables_due_soon_days", "vendor_expiry_warn_days"]));
    const v = (k: string, d: number) => String(rows.find((r) => r.key === k)?.value ?? d);
    return { appr: v("approval_reminder_days", 2), due: v("payables_due_soon_days", 7), warn: v("vendor_expiry_warn_days", 30) };
  }, []).data || { appr: "2", due: "7", warn: "30" };
  const about = (t: string) => t.replace("{appr}", days.appr).replace("{due}", days.due).replace("{warn}", days.warn);
  const [busy, setBusy] = useState("");
  const pref = (k: string): Pref => data?.find((p) => p.category === k) || { category: k, in_app: true, email: true };
  const set = async (k: string, field: "in_app" | "email", v: boolean) => {
    const put = (x: boolean) => setData((cur) => [...(cur || []).filter((p) => p.category !== k), { ...pref(k), [field]: x }]);
    setBusy(k); put(v);
    try {
      if (field === "in_app") await rpc("set_notification_pref", { p_category: k, p_in_app: v });
      else await rpc("set_notification_email", { p_category: k, p_email: v });
      toast(`${field === "email" ? "Email" : "Notifications"} turned ${v ? "on" : "off"}`);
    } catch (e) { put(!v); toast(errText(e)); } finally { setBusy(""); }
  };
  if (error) return <ErrorBox msg={error} retry={reload} />;
  if (!data) return <Loading />;
  return <>
    <div className="card">
      <div className="card-h"><h2>What you're told about</h2></div>
      {CATEGORIES.map((c) => {
        const p = pref(c.k);
        return (
          <div key={c.k} className="pref">
            <div className="pmain"><b style={{ fontWeight: 600 }}>{c.l}</b><div className="muted" style={{ fontSize: 13, marginTop: 2 }}>{about(c.about)}</div></div>
            <div className="pchecks">
              <label className="check">
                <input type="checkbox" aria-label={`${c.l} in the app`} checked={c.locked ? true : p.in_app} disabled={c.locked || busy === c.k}
                  onChange={(e) => set(c.k, "in_app", e.target.checked)} /> {c.locked ? "Always in the app" : "In the app"}</label>
              {EMAILS.has(c.k) ? <label className="check">
                <input type="checkbox" aria-label={`${c.l} by email`} checked={p.in_app && p.email} disabled={!p.in_app || busy === c.k}
                  onChange={(e) => set(c.k, "email", e.target.checked)} /> Email</label>
                : <span className="faint" style={{ fontSize: 12.5 }}>No emails</span>}
            </div>
          </div>);
      })}
    </div>
    <p className="faint" style={{ fontSize: 12.5, marginTop: 12 }}>
      Emails come from the MCA Procurement Gmail account. Turning a kind off in the app stops its emails too. Approvals and budget
      adjustments waiting for you also show on <Link to="/approvals">Approvals</Link>.</p>
    {mail && <div className="card" style={{ marginTop: 16 }}>
      <div className="card-h"><h2>Email sending</h2><span className="faint" style={{ fontSize: 12.5 }}>Administrators only</span></div>
      <div className="card-b" style={{ fontSize: 13.5 }}>
        {!mail.enabled ? <p style={{ margin: 0 }}>Email copies are turned off in settings (<code>email_notifications_enabled</code>).</p> : <>
          <p style={{ margin: "0 0 6px" }}>{mail.sent_24h} sent in the last day{mail.last_sent ? `, last at ${fdatetime(mail.last_sent)}` : ""}. {mail.waiting} waiting to go out.
            {mail.failed_7d > 0 && ` ${mail.failed_7d} failed this week.`}</p>
          {mail.waiting > 0 && !mail.last_sent && <p className="muted" style={{ margin: "0 0 6px" }}>Nothing has been sent yet. If this stays, check that the Gmail app password is saved as the SMTP_PASS secret of the send-emails function.</p>}
          {mail.last_error && <p className="muted" style={{ margin: 0 }}>Last error: {mail.last_error}</p>}
        </>}
      </div>
    </div>}
  </>;
}
