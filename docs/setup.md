# MCA Procurement: database setup

The procurement database runs in its own Supabase project, separate from the MCA Tool.

## What is in the database (Phase 3 and 4 backend)

| Migration | Contents |
|---|---|
| `20261222000100_foundation` | 12 roles, 22 permissions, user profiles, departments, settings, append-only audit log, notifications, user administration |
| `20261222000200_projects_vendors` | Projects (job number, PM, client, contract value), project members, 10 cost codes, vendors, vendor tax details |
| `20261222000300_purchase_orders` | PO numbering, purchase orders, revisions, line items, approval rules and steps, the `po_summary` view |
| `20261222000900_grants` | Locks access down: read-only tables for signed-in users, and only the API functions are callable |
| `20261222001000_app_support` | Read helpers for the web app (`my_access`, `po_actions`, `my_approval_queue`, `po_history`) and the `project_summary` and `vendor_summary` views |
| `20261223000100_receiving` | Goods received and returns to vendor (`record_goods_receipt`, `void_goods_receipt`), the `po_receiving` view, stable line keys across PO revisions, and `received_amount` on `po_summary` |
| `20261224000100_budgets` | Budgets by project and cost code, locking, budget adjustments with approval, threshold alerts, and the read functions `budget_summary`, `po_budget_impact` and `project_budget_info` |
| `20261225000100_invoices` | Vendor invoices and credit notes (`record_vendor_invoice`, `decide_vendor_invoice`, `void_vendor_invoice`), matching against receiving and the PO, retainage, the `po_invoicing` view, and invoiced amounts on `po_summary` and `budget_summary` |
| `20261226000100_payments` | Vendor payments (`record_payment`, `void_payment`) applied to invoices, retainage and credit notes, the `invoice_balances` and `payables` views, and paid amounts on `po_summary`, `project_summary` and `vendor_summary` |
| `20261227000100_reconciliation` | Reconciliation items opened and cleared by deferred triggers on receipts, invoices, payments and PO revisions, `resolve_reconciliation_item`, a close guard on POs, and the `po_reconciliation` and `vendor_balances` views. It checks every existing PO once when applied |
| `20261228000100_documents` | The `documents` table, the private `procurement-docs` storage bucket and its read policy, `begin_document`, `remove_document`, `po_document_data` and `save_company_settings` for users, and `begin_po_pdf` and `complete_document` for the Edge Function only |
| `20261229000100_reporting` | Read-only report functions `report_projects`, `report_vendors`, `report_cost_codes`, `report_po_register`, `report_ap_aging`, `report_payments` and `report_monthly`, a per-person limit on report requests, and `log_report_export` |
| `20261229000200_search_path` | Pins the search path on `rev_code` and `report_check_dates` |
| `20261230000100_notifications` | Notification settings per person (`notification_prefs`, `set_notification_pref`), `mark_all_notifications_read`, `notify` honoring the settings, and the daily `run_notification_reminders` job, scheduled with pg_cron where it is available |

The web app is in `web/` (see `web/README.md`). See the roadmap in `phase-1-architecture-assessment.md`.

## Edge Function

`supabase/functions/documents` handles every file. Deploy it with JWT verification off, because it checks the caller's token itself and the browser's preflight request carries no token:

```bash
supabase functions deploy documents --no-verify-jwt --project-ref <project ref>
```

It uses the `SUPABASE_URL`, `SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY` values Supabase provides to every function. Nobody can write to the `procurement-docs` bucket directly. The function reads the file's first bytes and accepts only PDF, PNG, JPEG and WebP, whatever the browser says the file is. It also refuses PDFs that contain scripts or launch actions, since there is no malware scanner yet. It asks the database, as the signed-in user, whether they may attach that kind of file to that record, stores the file with the service key, and records its size and SHA-256.

## Security settings to change in the Supabase dashboard

1. Authentication, Sign In / Providers: turn off "Allow new users to sign up". Add people under Authentication, Users, Add user (or invite them).
2. Authentication, Passwords: turn on leaked password protection.

New users start inactive with no role. An administrator activates them and assigns roles.

## First administrator

Nobody becomes an administrator automatically. After the first person's account exists, run this once in the SQL editor, with their email:

```sql
update public.profiles set is_active = true where email = lower('<their email>');
insert into public.user_roles (user_id, role_id)
select id, 'administrator' from public.profiles where email = lower('<their email>');
```

## Defaults you can change later

- PO numbers: `MCA-{JOB}-{SEQ}`, 4 digits, a separate sequence per job (`set_numbering_scheme`).
- Approval levels: level 1 project manager from $0; level 2 Procurement Manager from $2,500.01; level 3 Vice President from $10,000.01; level 4 President from $25,000.01 (`save_approval_rule`).
- Over-receipt tolerance: 0%, so a line can't be received past its ordered quantity (`over_receipt_tolerance_percent` in `app_settings`).
- Budgets: the project manager or anyone with budget rights (Administrator, President, Vice President) drafts a budget. Only budget rights can lock it or approve an adjustment, and nobody approves their own. Budgets are visible only to roles with financial visibility on the project.
- Budget alerts: 75%, 90% and 100% of a cost code's budget committed (`budget_alert_thresholds` in `app_settings`). Each threshold alerts once per cost code. Spending on a cost code with no budget alerts once. Alerts start when the budget is locked.
- Invoice matching: an invoice goes on hold if it bills more than was received or ordered, a price after discount above the PO (`invoice_price_tolerance_percent`, 0), a different tax rate, freight or charges above the PO, a running total above the approved total (`invoice_total_tolerance_amount`, 0), or has the same vendor, date and amount as another invoice. Someone with `reconcile.resolve` (Administrator, Accounting) releases or rejects it, and it can't be the person who recorded it. Credit notes can't credit more than has been billed.
- Payments: numbered `PAY-{year}-{0001}` with no gaps. A payment can't be more than what is open on each invoice, retainage or credit note, and a paid invoice or used credit note can't be voided until its payment is voided. The person who recorded an invoice can't pay it (`payment_separation_of_duties`, on).
- Reconciliation: items are `billed_not_received`, `billed_over_ordered`, `over_committed` and `vendor_credit`. Differences up to `reconcile_tolerance_amount` dollars or `reconcile_tolerance_percent` of the line or PO (both 0) are ignored. An accepted item stays accepted unless the difference grows. Accepting needs `reconcile.resolve` (accounting and admin) and writes an audit entry. Items are visible to `finance.view` and `reconcile.resolve` holders.
- Documents: up to 15 MB (`document_max_mb`). What can be attached where: quotes and photos on a PO (`po.create`), delivery slips and photos on a receipt (`grn.create`), invoice scans on an invoice (`invoice.record`), proof of payment on a payment (`payment.record`), W-9s, insurance certificates and licenses on a vendor (`vendor.manage`). A document is visible to whoever can see its record. W-9s are visible only to `vendor.manage`. The uploader or anyone with the same permission can remove a document with a reason: it is hidden and the file is kept. PO PDFs can't be removed.
- PO PDFs: one per approved revision, never overwritten. Company name, address, phone, email and PO terms come from Settings, Company (`company` and `po_terms` in `app_settings`). A PDF already stored keeps what it was made with.
- Reports: each report needs `finance.view` and covers only projects where the person has it. Payables aging counts days past due on the company's today (`timezone`). A person can run `report_calls_per_minute` (60) report requests a minute. Export to CSV needs `report.export` (not Lead Estimator or Approver) and writes an `export` audit entry with the report, filters and row count. In the CSV, text starting with `=`, `+`, `-` or `@` gets a leading apostrophe so a spreadsheet doesn't run it.
- Notifications: kinds are approvals, your POs, budgets, invoices and payables, reconciliation, vendor insurance and licenses, and other. Each person can turn any kind off except approvals. `run_notification_reminders` runs at 17:00 UTC (7:00 am Hawaii) as the pg_cron job `procurement-daily-reminders`. It reminds approvers when a PO has waited `approval_reminder_days` (2) at their level, then every 2 days. It sends people with `payment.record` a summary of approved invoices due within `payables_due_soon_days` (7) or past due, when the list changes and each Monday. It warns `vendor.manage` holders `vendor_expiry_warn_days` (30) before vendor insurance or a license expires, and again once it has. It tells the requester when an issued PO passes its required date and isn't fully received, then weekly. It deletes read notifications older than `notification_retention_days` (365). Every reminder has a dedupe key, so a second run the same day sends nothing. Email copies are queued (`email_status = 'pending'`); nothing sends them yet.
- Due dates come from the vendor's terms ("Net 30" is 30 days after the invoice date) unless one is entered.
- Settings table: default tax percent, budget alert thresholds, time zone (`Pacific/Honolulu`).

## Running the tests locally

```bash
PGHOST=<socket dir> PGPORT=<port> supabase/tests/run_local.sh
```

This rebuilds a throwaway local database with a small stand-in for Supabase Auth, applies every migration and runs the lifecycle tests and the 40-connection PO numbering test. Never run `supabase/tests/supabase_stub.sql` against a Supabase project.
