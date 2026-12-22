import { StrictMode, useSyncExternalStore, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { Navigate, Route, Routes, unstable_HistoryRouter as HistoryRouter } from "react-router-dom";
import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "./styles.css";
import "./theme.css";
import { history, loginHeld } from "./lib/motion";
import { AuthProvider, useAuth } from "./lib/auth";
import { configured } from "./lib/supabase";
import { Loading, ToastProvider } from "./components/ui";
import { Login, Pending, NotConfigured, SetPassword } from "./pages/Login";
import { Dashboard } from "./pages/Dashboard";
import { ProjectsPage, ProjectPage } from "./pages/Projects";
import { POListPage } from "./pages/PurchaseOrders";
import { PODetailPage } from "./pages/PODetail";
import { POFormPage } from "./pages/POForm";
import { ApprovalsPage } from "./pages/Approvals";
import { VendorsPage, VendorPage } from "./pages/Vendors";
import { SettingsPage } from "./pages/Settings";
import { ReceivingPage } from "./pages/Receiving";
import { InvoicesPage } from "./pages/Invoices";
import { PaymentsPage } from "./pages/Payments";
import { ReconciliationPage } from "./pages/Reconciliation";
import { ReportsPage } from "./pages/Reports";
import { NotificationsPage } from "./pages/Notifications";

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
  if (!configured) return <NotConfigured />;
  return (
    <AuthProvider>
      <ToastProvider>
        <Gate>
          <Routes>
            <Route path="/" element={<Dashboard />} />
            <Route path="/projects" element={<ProjectsPage />} />
            <Route path="/projects/:id" element={<ProjectPage />} />
            <Route path="/purchase-orders" element={<POListPage />} />
            <Route path="/purchase-orders/new" element={<POFormPage />} />
            <Route path="/purchase-orders/:id" element={<PODetailPage />} />
            <Route path="/purchase-orders/:id/edit" element={<POFormPage />} />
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
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Gate>
      </ToastProvider>
    </AuthProvider>
  );
}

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
