import { lazy, StrictMode, Suspense, useEffect, useSyncExternalStore, type ComponentType, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { Navigate, Route, Routes, unstable_HistoryRouter as HistoryRouter, useLocation } from "react-router-dom";
import "@fontsource-variable/fraunces/full.css";
import "@fontsource-variable/fraunces/full-italic.css";
import "@fontsource-variable/schibsted-grotesk";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import "@fontsource/ibm-plex-mono/600.css";
import "./styles.css";
import "./theme.css";
import { history, loginHeld } from "./lib/motion";
import { AuthProvider, useAuth } from "./lib/auth";
import { configured } from "./lib/supabase";
import { Loading, PageLoading, ToastProvider } from "./components/ui";
import { Login, Pending, NotConfigured, SetPassword } from "./pages/Login";
import { Dashboard } from "./pages/Dashboard";
import { Shell } from "./components/Shell";

// Every screen but the dashboard loads in its own chunk. Once the workspace is open, the
// rest are fetched in the background, so moving between screens rarely waits on the network.
const loaders = {
  projects: () => import("./pages/Projects"),
  pos: () => import("./pages/PurchaseOrders"),
  poDetail: () => import("./pages/PODetail"),
  poForm: () => import("./pages/POForm"),
  approvals: () => import("./pages/Approvals"),
  vendors: () => import("./pages/Vendors"),
  settings: () => import("./pages/Settings"),
  receiving: () => import("./pages/Receiving"),
  invoices: () => import("./pages/Invoices"),
  payments: () => import("./pages/Payments"),
  reconciliation: () => import("./pages/Reconciliation"),
  reports: () => import("./pages/Reports"),
  notifications: () => import("./pages/Notifications"),
  consent: () => import("./pages/Consent"),
  workOrders: () => import("./pages/WorkOrders"),
};
function page<M, K extends keyof M>(load: () => Promise<M>, name: K) {
  return lazy(() => load().then((m) => ({ default: m[name] as unknown as ComponentType })));
}
const ProjectsPage = page(loaders.projects, "ProjectsPage");
const ProjectPage = page(loaders.projects, "ProjectPage");
const POListPage = page(loaders.pos, "POListPage");
const PODetailPage = page(loaders.poDetail, "PODetailPage");
const POFormPage = page(loaders.poForm, "POFormPage");
const ApprovalsPage = page(loaders.approvals, "ApprovalsPage");
const VendorsPage = page(loaders.vendors, "VendorsPage");
const VendorPage = page(loaders.vendors, "VendorPage");
const SettingsPage = page(loaders.settings, "SettingsPage");
const ReceivingPage = page(loaders.receiving, "ReceivingPage");
const InvoicesPage = page(loaders.invoices, "InvoicesPage");
const PaymentsPage = page(loaders.payments, "PaymentsPage");
const ReconciliationPage = page(loaders.reconciliation, "ReconciliationPage");
const ReportsPage = page(loaders.reports, "ReportsPage");
const NotificationsPage = page(loaders.notifications, "NotificationsPage");
const ConsentPage = page(loaders.consent, "ConsentPage");
const WOListPage = page(loaders.workOrders, "WOListPage");
const WOFormPage = page(loaders.workOrders, "WOFormPage");
const WODetailPage = page(loaders.workOrders, "WODetailPage");
// The subcontractor's signing page. Public: no account, so it stays outside the sign-in gate.
const SignPage = page(() => import("./pages/Sign"), "SignPage");

function Prefetch() {
  useEffect(() => {
    const idle = window.requestIdleCallback ?? ((f: () => void) => window.setTimeout(f, 1200));
    const id = idle(() => { for (const load of Object.values(loaders)) load().catch(() => {}); });
    return () => { if (window.cancelIdleCallback && typeof id === "number") window.cancelIdleCallback(id); };
  }, []);
  return null;
}

function Gate({ children }: { children: ReactNode }) {
  const { session, access, loading, recovering } = useAuth();
  const held = useSyncExternalStore(loginHeld.subscribe, loginHeld.get);
  if (loading) return <div className="center"><Loading /></div>;
  if (!session || held) return <Login />;
  if (recovering) return <SetPassword />;
  if (!access?.is_active) return <Pending />;
  return <>{children}</>;
}

function App() {
  const { pathname } = useLocation();
  if (!configured) return <NotConfigured />;
  if (pathname.replace(/\/$/, "") === "/sign") return <Suspense fallback={<div className="center"><Loading /></div>}><SignPage /></Suspense>;
  return (
    <AuthProvider>
      <ToastProvider>
        <Gate>
          <Prefetch />
          <Suspense fallback={<Shell crumbs={[[""]]}><PageLoading /></Shell>}>
          <Routes>
            <Route path="/" element={<Dashboard />} />
            <Route path="/projects" element={<ProjectsPage />} />
            <Route path="/projects/:id" element={<ProjectPage />} />
            <Route path="/purchase-orders" element={<POListPage />} />
            <Route path="/purchase-orders/new" element={<POFormPage />} />
            <Route path="/purchase-orders/:id" element={<PODetailPage />} />
            <Route path="/purchase-orders/:id/edit" element={<POFormPage />} />
            <Route path="/work-orders" element={<WOListPage />} />
            <Route path="/work-orders/new" element={<WOFormPage />} />
            <Route path="/work-orders/:id" element={<WODetailPage />} />
            <Route path="/work-orders/:id/edit" element={<WOFormPage />} />
            <Route path="/approvals" element={<ApprovalsPage />} />
            <Route path="/receiving" element={<ReceivingPage />} />
            <Route path="/invoices" element={<InvoicesPage />} />
            <Route path="/payments" element={<PaymentsPage />} />
            <Route path="/reconciliation" element={<ReconciliationPage />} />
            <Route path="/reports" element={<ReportsPage />} />
            <Route path="/notifications" element={<NotificationsPage />} />
            <Route path="/vendors" element={<VendorsPage />} />
            <Route path="/vendors/:id" element={<VendorPage />} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="/oauth/consent" element={<ConsentPage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
          </Suspense>
        </Gate>
      </ToastProvider>
    </AuthProvider>
  );
}

// A table that scrolls sideways must be reachable by keyboard. Any .tw wider than its box
// becomes a focusable, named region; it goes back to plain when it fits again.
function markScrollers() {
  for (const el of document.querySelectorAll<HTMLElement>(".tw, .lifecycle")) {
    const scrolls = el.scrollWidth > el.clientWidth + 1;
    if (scrolls && !el.hasAttribute("tabindex")) {
      el.tabIndex = 0; el.setAttribute("role", "region");
      const h = el.classList.contains("lifecycle") ? "Purchase order lifecycle" : el.closest(".card")?.querySelector(".card-h h2")?.textContent;
      el.setAttribute("aria-label", h ? `${h}, scrolls sideways` : "Table, scrolls sideways");
    } else if (!scrolls && el.hasAttribute("tabindex")) {
      el.removeAttribute("tabindex"); el.removeAttribute("role"); el.removeAttribute("aria-label");
    }
  }
}
let markQueued = false;
const queueMark = () => { if (!markQueued) { markQueued = true; requestAnimationFrame(() => { markQueued = false; markScrollers(); }); } };
new MutationObserver(queueMark).observe(document.getElementById("root")!, { childList: true, subtree: true });
window.addEventListener("resize", queueMark);

// Refuse to run inside another site's frame (clickjacking). GitHub Pages can't send
// X-Frame-Options or frame-ancestors, so the page checks for itself.
if (window.top !== window.self) {
  document.body.innerHTML = "";
  const p = document.createElement("p");
  p.style.cssText = "font:15px system-ui;padding:24px";
  const a = document.createElement("a");
  a.href = window.location.href; a.target = "_top"; a.rel = "noopener"; a.textContent = "Open MCA Procurement in its own window";
  p.append(a);
  document.body.append(p);
  throw new Error("MCA Procurement won't run inside a frame");
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <HistoryRouter history={history} basename={import.meta.env.BASE_URL.replace(/\/$/, "")} useTransitions={false}>
      <App />
    </HistoryRouter>
  </StrictMode>,
);
