import { useEffect, useState, type ReactNode } from "react";
import { Link, NavLink, useNavigate } from "react-router-dom";
import { useAuth } from "../lib/auth";
import { db, q } from "../lib/data";
import { fdatetime } from "../lib/format";
import { rpc } from "../lib/supabase";
import { Icon } from "./ui";

// Phone bar order: the five most-used screens the user can see.
const MOBILE = ["/", "/purchase-orders", "/approvals", "/work-orders", "/receiving", "/invoices", "/payments", "/reconciliation", "/reports", "/projects", "/vendors", "/settings"];

type Notification = { id: string; title: string; body: string | null; link: string | null; is_read: boolean; created_at: string };

export function Shell({ crumbs, children }: { crumbs: [string, string?][]; children: ReactNode }) {
  const { access, can, signOut } = useAuth();
  const nav = useNavigate();
  const [queue, setQueue] = useState(0);
  const [notes, setNotes] = useState<Notification[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [open, setOpen] = useState<"n" | "u" | null>(null);
  const [search, setSearch] = useState("");

  useEffect(() => {
    let live = true;
    const load = async () => {
      try {
        const ids = await rpc<string[]>("my_approval_queue");
        const [n, c] = await Promise.all([
          q<Notification[]>(db.from("notifications").select("id,title,body,link,is_read,created_at")
            .order("created_at", { ascending: false }).limit(15)),
          db.from("notifications").select("id", { count: "exact", head: true }).eq("is_read", false)]);
        if (live) { setQueue(ids.length); setNotes(n); setUnreadCount(c.count ?? 0); }
      } catch { /* the header stays usable without these */ }
    };
    load();
    const t = window.setInterval(load, 60000);
    // The Notifications page announces changes so the bell keeps up.
    window.addEventListener("notifications-changed", load);
    return () => { live = false; window.clearInterval(t); window.removeEventListener("notifications-changed", load); };
  }, []);

  const openNote = async (n: Notification) => {
    setOpen(null);
    if (!n.is_read) {
      await rpc("mark_notifications_read", { p_ids: [n.id] }).catch(() => {});
      setNotes((cur) => cur.map((x) => (x.id === n.id ? { ...x, is_read: true } : x)));
      setUnreadCount((c) => Math.max(0, c - 1));
    }
    if (n.link) nav(n.link);
  };
  const markAll = async () => {
    await rpc("mark_all_notifications_read").catch(() => {});
    setNotes((cur) => cur.map((x) => ({ ...x, is_read: true })));
    setUnreadCount(0);
    window.dispatchEvent(new Event("notifications-changed"));
  };

  const items: [string, string, string, boolean][] = [
    ["/", "Dashboard", "grid", true],
    ["/projects", "Projects", "folder", true],
    ["/purchase-orders", "Purchase Orders", "file", true],
    ["/work-orders", "Work Orders", "pen", true],
    ["/receiving", "Receiving", "truck", can("grn.create")],
    ["/invoices", "Invoices", "invoice", can("invoice.record") || can("reconcile.resolve") || can("finance.view")],
    ["/payments", "Payments", "pay", can("payment.record") || can("finance.view")],
    ["/reconciliation", "Reconciliation", "scale", can("reconcile.resolve") || can("finance.view")],
    ["/reports", "Reports", "chart", can("finance.view")],
    ["/vendors", "Vendors", "store", true],
    ["/approvals", "Approvals", "check", can("po.approve")],
    ["/settings", "Settings", "gear", can("users.manage") || can("settings.manage") || can("numbering.configure")],
  ];
  const initials = (access?.full_name || access?.email || "?").split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase();

  return (
    <div className="app">
      <aside className="side">
        <div className="brand"><div className="logo">MCA</div><div><b>MCA Procurement</b><span>MC Aquatic Construction</span></div></div>
        <nav className="nav">
          {items.filter((i) => i[3]).map(([to, l, ic]) => (
            <NavLink key={to} to={to} end={to === "/"} className={({ isActive }) => (isActive ? "on" : "")} title={l}>
              {({ isActive }) => <>
                {isActive && <i className="ind" aria-hidden="true" />}
                <Icon n={ic} /><span>{l}</span>
                {to === "/approvals" && queue > 0 && <span className="cnt">{queue}</span>}
              </>}
            </NavLink>
          ))}
        </nav>
        <div className="side-foot">Procurement</div>
      </aside>
      <div className="main">
        <header className="top">
          <div className="crumb">
            {crumbs.map(([t, to], i) => i === crumbs.length - 1
              ? <b key={i}>{t}</b>
              : <span key={i} style={{ display: "contents" }}><Link to={to || "/"} className="muted">{t}</Link><Icon n="chev" /></span>)}
          </div>
          <form className="search" onSubmit={(e) => { e.preventDefault(); if (search.trim()) nav(`/purchase-orders?q=${encodeURIComponent(search.trim())}`); }}>
            <Icon n="search" />
            <input placeholder="Search POs by number, vendor or description" aria-label="Search purchase orders"
              value={search} onChange={(e) => setSearch(e.target.value)} />
          </form>
          <div className="rel">
            <button className="iconbtn" aria-label={unreadCount ? `Notifications, ${unreadCount} unread` : "Notifications"} onClick={() => setOpen(open === "n" ? null : "n")}>
              <Icon n="bell" />{unreadCount > 0 && <span className="dot" />}
            </button>
            {open === "n" && (
              <div className="notif">
                <div className="card-h"><h2>Notifications</h2>{unreadCount > 0 && <div className="acts"><button className="btn sm ghost" onClick={markAll}>Mark all read</button></div>}</div>
                {notes.length === 0 ? <div className="empty">No notifications yet.</div> : (
                  <ul className="list">{notes.map((n) => (
                    <li key={n.id} className={n.is_read ? "" : "unread"} onClick={() => openNote(n)}>
                      <div><div className="t1" style={{ whiteSpace: "normal" }}>{n.title}</div>
                        {n.body && <div className="t2">{n.body}</div>}<div className="t2">{fdatetime(n.created_at)}</div></div>
                    </li>))}</ul>)}
                <div className="notif-f"><Link to="/notifications" onClick={() => setOpen(null)}>See all{unreadCount ? ` (${unreadCount} unread)` : ""}</Link>
                  <Link to="/notifications?tab=settings" onClick={() => setOpen(null)}>Settings</Link></div>
              </div>)}
          </div>
          <div className="rel">
            <button className="avatar" style={{ border: 0, cursor: "pointer" }} aria-label="Account" onClick={() => setOpen(open === "u" ? null : "u")}>{initials}</button>
            {open === "u" && (
              <div className="menu">
                <div style={{ padding: "8px 10px" }}><b>{access?.full_name || access?.email}</b><div className="faint" style={{ fontSize: 12 }}>{access?.email}</div>
                  <div className="faint" style={{ fontSize: 12, marginTop: 4 }}>{access?.roles.map((r) => r.replace(/_/g, " ")).join(", ") || "No role"}</div></div>
                <Link className="mi" to="/notifications?tab=settings" onClick={() => setOpen(null)}>Notification settings</Link>
                <button className="mi" onClick={signOut}>Sign out</button>
              </div>)}
          </div>
        </header>
        <main className="page">{children}</main>
      </div>
      <nav className="mbar">
        {MOBILE.map((to) => items.find((i) => i[0] === to && i[3])).filter((i) => i !== undefined).slice(0, 5).map(([to, l, ic]) => (
          <NavLink key={to} to={to} end={to === "/"} className={({ isActive }) => (isActive ? "on" : "")}><Icon n={ic} />{l.split(" ")[0]}</NavLink>
        ))}
      </nav>
    </div>
  );
}
