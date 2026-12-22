const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function fdate(s?: string | null): string {
  if (!s) return "";
  const [y, m, d] = s.slice(0, 10).split("-");
  return `${MON[+m - 1]} ${+d}, ${y}`;
}

export function fdatetime(s?: string | null): string {
  if (!s) return "";
  const d = new Date(s);
  return d.toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
}

export const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

export const STATUS_LABEL: Record<string, string> = {
  draft: "Draft", under_review: "Under Review", approved: "Approved", issued: "Issued",
  partially_received: "Partially Received", received: "Received", closed: "Closed", rejected: "Rejected",
  revision_requested: "Revision Requested", on_hold: "On Hold", voided: "Voided",
  superseded: "Superseded", cancelled: "Cancelled", pending: "Pending", skipped: "Skipped",
  requested: "Requested", planning: "Planning", active: "Active", completed: "Completed",
  sent: "Sent for signature", signed: "Signed", declined: "Declined",
};

export const STATUS_COLOR: Record<string, string> = {
  draft: "gray", under_review: "amber", approved: "green", issued: "blue", partially_received: "blueo",
  received: "green", closed: "dark", rejected: "red", revision_requested: "amber", on_hold: "amber",
  voided: "redo", superseded: "gray", cancelled: "gray", pending: "amber", skipped: "gray",
  requested: "amber", planning: "gray", active: "green", completed: "dark",
  sent: "blue", signed: "green", declined: "red",
};

export const label = (s?: string | null) => (s ? STATUS_LABEL[s] || s : "");
export const revLabel = (n?: number | null) => (n ? `Rev ${String(n).padStart(2, "0")}` : "Original");
export const personName = (p?: { full_name?: string | null; email?: string | null } | null) =>
  p ? p.full_name || p.email || "" : "";
