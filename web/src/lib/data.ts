import { useCallback, useEffect, useRef, useState } from "react";
import { errText, supabase } from "./supabase";

export type PoSummary = {
  id: string; po_number: string; project_id: string; job_number: string; vendor_id: string; vendor_name: string;
  status: string; requested_by: string; project_manager_id: string | null; created_at: string;
  original_amount: number | null; current_amount: number | null; approved_revision_no: number | null;
  committed_amount: number; pending_amount: number; open_revision_no: number | null;
  open_revision_status: string | null; description: string | null; received_amount: number;
  invoiced_amount: number; on_hold_amount: number; paid_amount: number;
};
export type Profile = { id: string; email: string; full_name: string; is_active: boolean; job_title: string | null;
  employee_code: string | null; phone: string | null; department_id: string | null; created_at: string;
  removed_at?: string | null; remove_reason?: string | null };
export type Project = { id: string; job_number: string; name: string; client_name: string | null; location: string | null;
  status: string; contract_value: number; project_manager_id: string | null; start_date: string | null; end_date: string | null };
export type ProjectSummary = Project & { po_count: number; committed_amount: number; pending_amount: number;
  draft_count: number; review_count: number;
  received_amount: number; invoiced_amount: number; paid_amount: number; wo_count: number; wo_committed_amount: number };
export type Vendor = { id: string; vendor_code: string; name: string; category: string | null; contact_name: string | null;
  phone: string | null; email: string | null; billing_address: string | null; payment_terms: string; is_active: boolean;
  notes: string | null; is_subcontractor: boolean; trade: string | null };
export type VendorSummary = Vendor & { po_count: number; committed_amount: number; pending_amount: number; project_count: number };

export type WorkOrder = { id: string; wo_number: string; project_id: string; vendor_id: string; status: string; title: string;
  scope_of_work: string | null; start_date: string | null; completion_date: string | null; payment_terms: string | null;
  retainage_percent: number; site_contact: string | null; notes: string | null; signer_name: string | null; signer_email: string | null;
  total: number; version: number; created_by: string; created_at: string; sent_at: string | null; sent_by: string | null;
  signed_at: string | null; completed_at: string | null; voided_at: string | null; void_reason: string | null };
export type WorkOrderLine = { id: string; wo_id: string; line_no: number; description: string; quantity: number; unit: string;
  unit_price: number; line_total: number; cost_code_id: string };
export type WorkOrderSummary = { id: string; wo_number: string; project_id: string; job_number: string; project_name: string;
  vendor_id: string; vendor_name: string; trade: string | null; status: string; title: string; total: number; start_date: string | null;
  completion_date: string | null; signer_name: string | null; signer_email: string | null; created_by: string; created_at: string;
  sent_at: string | null; signed_at: string | null; updated_at: string };
export type Compliance = { ok: boolean; items: { kind: string; label: string; status: "current" | "missing" | "expired" | "no_expiry"; expires_on: string | null }[] };
export type CostCode = { id: string; code: string; name: string; sort_order: number; is_active: boolean };
export type Department = { id: string; name: string; is_active: boolean };
export type Revision = {
  id: string; po_id: string; revision_no: number; status: string; version: number; description: string; po_date: string;
  required_date: string | null; payment_terms: string | null; delivery_instructions: string | null; ship_to: string | null;
  vendor_contact_name: string | null; vendor_phone: string | null; vendor_email: string | null; request_date: string | null;
  request_reason: string | null; change_reason: string | null; freight: number; freight_cost_code_id: string | null;
  additional_charges: number; additional_charges_note: string | null; additional_cost_code_id: string | null;
  subtotal: number; discount_total: number; tax_total: number; grand_total: number; approval_round: number;
  submitted_by: string | null; submitted_at: string | null; approved_at: string | null; created_at: string;
};
export type Line = { id: string; revision_id: string; line_no: number; line_key: string; item_code: string | null; description: string;
  quantity: number; unit: string; unit_price: number; discount_percent: number; tax_percent: number; cost_code_id: string;
  gross_amount: number; discount_amount: number; net_amount: number; tax_amount: number; line_total: number };
export type Step = { id: string; revision_id: string; round: number; level: number; approver_kind: string;
  approver_role_id: string | null; approver_user_id: string | null; status: string; note: string | null;
  decided_by: string | null; decided_at: string | null; comment: string | null };

export type ReceivingLine = { po_id: string; po_line_id: string; line_key: string; line_no: number; item_code: string | null;
  description: string; unit: string; ordered_qty: number; line_total: number; received_qty: number; returned_qty: number;
  net_qty: number; remaining_qty: number; received_amount: number };
export type Receipt = { id: string; po_id: string; kind: "receipt" | "return"; seq: number; grn_number: string; revision_id: string;
  received_on: string; delivery_ref: string | null; notes: string | null; reason: string | null; status: "posted" | "voided";
  voided_at: string | null; voided_by: string | null; void_reason: string | null; created_by: string; created_at: string };
export type ReceiptLine = { id: string; receipt_id: string; line_key: string; po_line_id: string; quantity: number; amount: number;
  condition_note: string | null };

/** Small data hook: runs fn, exposes data/error/loading and a reload. Ignores stale responses. */
export function useLoad<T>(fn: () => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const seq = useRef(0);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const run = useCallback(fn, deps);
  const reload = useCallback(async () => {
    const my = ++seq.current;
    setLoading(true);
    try {
      const d = await run();
      if (my === seq.current) { setData(d); setError(null); }
    } catch (e) {
      if (my === seq.current) setError(errText(e));
    } finally {
      if (my === seq.current) setLoading(false);
    }
  }, [run]);
  useEffect(() => { reload(); }, [reload]);
  return { data, error, loading, reload, setData };
}

/** Select helper that throws readable errors. */
export async function q<T>(p: PromiseLike<{ data: T | null; error: unknown }>): Promise<T> {
  const { data, error } = await p;
  if (error) throw new Error(errText(error));
  return data as T;
}

export const db = supabase;

/** Profiles keyed by id, for showing names. */
export async function loadPeople(): Promise<Record<string, Profile>> {
  const rows = await q<Profile[]>(db.from("profiles").select("*").order("full_name"));
  return Object.fromEntries(rows.map((p) => [p.id, p]));
}
