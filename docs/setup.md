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
| `20261230000200_notification_email` | The email queue (`claim_notification_emails`, `finish_notification_emails` for the Edge Function only), email on or off per kind (`set_notification_email`), `notification_email_status` for administrators, and a pg_cron job that calls the `send-emails` function every 5 minutes |
| `20261230000300_pg_net_schema` | Moves the pg_net extension from `public` to `extensions` where it was installed in `public` |
| `20261231000100_hardening` | 2,000-character limit on PO void and close reasons, and roles, permissions and departments readable by active users only |
| `20270101000100_work_order_types` | Adds the `work_order_pdf` document kind. Applied on its own, before the next file, because Postgres can't use a new enum value in the same transaction |
| `20270101000200_work_orders` | Work orders: subcontractors on the vendor list, the W-9, insurance and license check, `WO-<job>-<seq>` numbering, the signing links, the outbound email queue for subcontractors, sent and signed work orders in the budget, and the daily document check |

The web app is in `web/` (see `web/README.md`). See the roadmap in `phase-1-architecture-assessment.md`.

## Edge Function

`supabase/functions/documents` handles every file. Deploy it with JWT verification off, because it checks the caller's token itself and the browser's preflight request carries no token:

```bash
supabase functions deploy documents --no-verify-jwt --project-ref <project ref>
```

It uses the `SUPABASE_URL`, `SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY` values Supabase provides to every function. Nobody can write to the `procurement-docs` bucket directly. The function reads the file's first bytes and accepts only PDF, PNG, JPEG and WebP, whatever the browser says the file is. It also refuses PDFs that contain scripts or launch actions, since there is no malware scanner yet. It asks the database, as the signed-in user, whether they may attach that kind of file to that record, stores the file with the service key, and records its size and SHA-256.

### Notification emails

`supabase/functions/send-emails` sends the queued email copies through the same Gmail account Supabase Auth uses for sign-in emails. pg_cron calls it every 5 minutes, only while something is waiting, with a shared secret. Deploy it with JWT verification off:

```bash
supabase functions deploy send-emails --no-verify-jwt --project-ref <project ref>
```

It needs these function secrets (Edge Functions, Secrets in the dashboard):

| Secret | Value |
|---|---|
| `SMTP_USER` | The Gmail address, the same as Authentication, SMTP settings, username |
| `SMTP_PASS` | The Gmail app password, the same one saved in the Auth SMTP settings. Supabase doesn't show it again, so paste it here yourself |
| `SMTP_HOST`, `SMTP_PORT` | `smtp.gmail.com` and `465`. Edge Functions can't connect out on port 587, which Auth uses |
| `EMAIL_FROM` | For example `MCA Procurement <the Gmail address>` |
| `EMAIL_CRON_SECRET` | A long random value |

The database needs two Vault secrets so pg_cron can call the function, `send_emails_url` (`https://<project ref>.supabase.co/functions/v1/send-emails`) and `send_emails_secret` (the same value as `EMAIL_CRON_SECRET`):

```sql
select vault.create_secret('https://<project ref>.supabase.co/functions/v1/send-emails', 'send_emails_url');
select vault.create_secret('<the same random value>', 'send_emails_secret');
```

Until `SMTP_PASS` is saved the function sends nothing and emails stay queued. Copies older than 2 days are dropped rather than sent late. Each copy is tried 3 times. Up to `email_batch_size` (20) go out per run. A regular Gmail account can send about 500 emails a day. Administrators see what was sent and the last error at the bottom of Notifications, Settings. To stop all notification emails, set `email_notifications_enabled` to `false`.

### Claude connector

`supabase/functions/mcp` lets people work in the app from Claude. It is a remote MCP server: each person adds it in Claude as a custom connector and signs in with their own MCA Procurement account. Claude then acts as that person, through the same database functions and views as the web app, so roles, approval limits, budgets and separation of duties apply as they do on screen. The function never uses the service key.

Deploy it with JWT verification off. It checks the token itself, so it can answer a missing or expired token with the 401 challenge MCP clients expect:

```
supabase functions deploy mcp --no-verify-jwt --project-ref <project ref>
```

Sign-in uses the Supabase Auth OAuth 2.1 server:

1. Authentication, OAuth Server: enabled, with the authorization path `/oauth/consent`. That is the app's consent page (`web/src/pages/Consent.tsx`). Leave dynamic client registration off.
2. Authentication, OAuth Apps: one public client named Claude, with the redirect URIs `https://claude.ai/api/mcp/auth_callback` and `https://claude.com/api/mcp/auth_callback`. A public client has no secret. It uses PKCE.

To connect, in Claude: Settings, Connectors, Add custom connector. Name it MCA Procurement, give the URL `https://<project ref>.supabase.co/functions/v1/mcp`, and under Advanced settings give the Claude client's ID. Claude opens the app's sign-in and consent page; after Allow, the connector is ready. Each person can disconnect from Claude's settings. Removing the client under OAuth Apps cuts everyone off.

The tools: `whoami`, `list_projects`, `project_budget`, `search_purchase_orders`, `get_purchase_order`, `my_approvals`, `decide_purchase_order`, `create_purchase_order`, `submit_purchase_order`, `issue_purchase_order`, `receive_goods`, `list_invoices`, `decide_invoice`, `list_vendors`, `run_report` and `list_notifications`. There is no tool for payments, voids, vendor or user administration; those stay in the web app.

### Work orders and signing

A work order is for a subcontractor: a vendor marked as one on its vendor page (Subcontractor button, with a trade). Numbers are `WO-<job number>-<4-digit sequence>`, counted per job, and never reused. The permissions are `wo.create` (administrator, procurement manager, project manager, project coordinator) and `wo.send` (administrator, procurement manager, project manager). There is no approval step. A work order counts against the job budget from the moment it is sent until it is recalled or voided.

Before a work order can be sent, the subcontractor needs three documents on its vendor page, none expired: a W-9, an insurance certificate with an expiry date and a license with an expiry date. If one is missing or expired, the send stops, nothing goes to the subcontractor, and the President, Vice President and the job's project manager get a notification and an email. People with those roles are found by role, so they must be active users with the `president` or `vice_president` role. Every day at 17:05 UTC, `run_work_order_compliance` checks subcontractors with sent or signed work orders and emails the same people once per change if a document has lapsed.

Each work order needs a document to sign: a PDF uploaded under "Document to sign" on the work order page, while it is a draft (or declined). It must open without a password. Sending stops until there is one. The signing email attaches it (if all files together are over 15 MB, they aren't attached and the email says to open them from the link), and the signing page lists it with an Open button. The work order snapshot keeps each file's SHA-256, and the signing function checks the stored file against it before showing it or building the signed PDF. The signed PDF is the uploaded pages, each stamped at the foot with the work order number, signer and time, then the work order summary with the signature, then the signing record with every fingerprint. Once sent, the document can't be removed or added to until the work order is recalled.

Sending emails the signer a one-time link (`/sign#<token>`), good for `work_order_link_days` (30) days. Only a SHA-256 hash of the token is kept; the link itself is cleared from the email queue once the email is sent. The signing page is public and needs no account. It calls `supabase/functions/work-order-sign`, which uses the service key and only does five things: show the work order, open a document sent with it, sign, decline and download the signed PDF. Signing records the typed name, the drawn signature, the time, the IP address and the browser, stores the signed PDF under the work order's documents, emails it to the signer as an attachment, and notifies the sender and the project manager. Deploy it with JWT verification off:

```
supabase functions deploy work-order-sign --no-verify-jwt --project-ref <project ref>
```

Emails to subcontractors go through the same `send-emails` function and Gmail account as notification emails, so redeploy `send-emails` and `documents` with this change too. The terms printed on work orders are under Settings, Company.

## Security settings to change in the Supabase dashboard

1. Authentication, Sign In / Providers: turn off "Allow new users to sign up". Invite people from the app (Settings, Users, Invite people). Invites work with sign-ups turned off.
2. Authentication, Passwords: minimum length 10, with lower case, upper case and numbers required. The app's set-password screen checks the same rule.
3. Authentication, Passwords: leaked password protection, if the project is on the Pro plan or above. It isn't available on the Free plan.

The live project has 1 and 2. See `docs/security-qa.md` for the review and what is left.

New users start inactive with no role. An administrator activates them and assigns roles.

### Inviting people

Settings, Users, Invite people: an email, a name and the roles they should have. The `invite-user` Edge Function checks that the caller has `users.manage`, records the invite in `user_invites`, and asks Supabase Auth to send its invitation email (the "Invite user" template under Authentication, Emails; the link lands on the site URL). The person follows the link and chooses a password. Their account stays inactive: the people with `users.manage` get a notification and an email, and the person shows under "Waiting for approval" in Users. Approving gives them the invite's roles, or others ticked at that point, and emails them that they can sign in. Invites can be sent again or cancelled until approved. Someone who already has an account can't be invited. Deploy the function with JWT verification off (it checks the token itself):

```
supabase functions deploy invite-user --no-verify-jwt --project-ref <project ref>
```

Invitation and password reset links last 24 hours (Authentication, Emails, "Email OTP expiration", 86400 seconds on the live project).

### Removing people

Settings, Users, Edit, Remove user, with a reason. Accounts aren't deleted, because purchase orders, approvals and the audit log keep the person's name. Removing someone blocks their sign-in (a ban in Supabase Auth), makes them inactive, takes away their roles and project memberships, cancels an open invite, and moves them to the Removed list. It is refused while they are still the project manager of an open job, the named approver in an approval rule, or the approver a PO is waiting on, and for the last administrator. Restore, on the Removed list, lets them sign in again; they stay inactive with no roles until someone edits them. Deploy the function with JWT verification off:

```
supabase functions deploy remove-user --no-verify-jwt --project-ref <project ref>
```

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
- Notifications: kinds are approvals, your POs, budgets, invoices and payables, reconciliation, vendor insurance and licenses, and other. Each person can turn any kind off except approvals. `run_notification_reminders` runs at 17:00 UTC (7:00 am Hawaii) as the pg_cron job `procurement-daily-reminders`. It reminds approvers when a PO has waited `approval_reminder_days` (2) at their level, then every 2 days. It sends people with `payment.record` a summary of approved invoices due within `payables_due_soon_days` (7) or past due, when the list changes and each Monday. It warns `vendor.manage` holders `vendor_expiry_warn_days` (30) before vendor insurance or a license expires, and again once it has. It tells the requester when an issued PO passes its required date and isn't fully received, then weekly. It deletes read notifications older than `notification_retention_days` (365). Every reminder has a dedupe key, so a second run the same day sends nothing. Email copies are queued (`email_status = 'pending'`) and sent by the `send-emails` Edge Function, below.
- Due dates come from the vendor's terms ("Net 30" is 30 days after the invoice date) unless one is entered.
- Settings table: default tax percent, budget alert thresholds, time zone (`Pacific/Honolulu`).

## Running the tests locally

```bash
PGHOST=<socket dir> PGPORT=<port> supabase/tests/run_local.sh
```

This rebuilds a throwaway local database with a small stand-in for Supabase Auth, applies every migration and runs the lifecycle tests and the 40-connection PO numbering test. Never run `supabase/tests/supabase_stub.sql` against a Supabase project.

`web/e2e/run.sh` runs the browser walkthrough (`flow.mjs`) and then the connector test (`mcp.mjs`), which drives every connector tool as different seeded users against the same local database.
