# MCA Procurement: Phase 1 architecture assessment

Date: 2026-12-21
Scope: read-only inspection of the existing MCA Tool. Nothing in production was changed.

## Decision update (2026-12-21)

MCA Procurement will run in its own new Supabase project, completely separate from the MCA Tool's project. Sections 4, 6 and 7 below describe the in-tool option and are kept for reference. What changes:

- Procurement has its own Supabase Auth, its own user profiles and roles, and its own projects table with job number, PM, client, contract value and budget fields.
- Nothing is written to the MCA Tool's database. The tool stays exactly as it is.
- Users sign in to procurement separately. Projects and employees are entered in procurement (or imported once from a CSV export).
- The architecture rules stay the same: writes go through permission-checked database functions, money uses exact decimals, PO numbers come from a locked counter, and commitments, receipts, invoices and payments are separate records.

This document covers the nine Phase 1 deliverables from the master brief. Open decisions are collected at the end. Several of them block Phase 3.

## Contents

1. Existing system architecture report
2. Reusable component inventory
3. Database relationship assessment
4. Proposed procurement architecture
5. Security assessment
6. Integration dependency map
7. Database migration plan
8. Development roadmap
9. Risk and rollback plan
10. Open decisions

---

## 1. Existing system architecture report

### What I inspected

| Source | What it holds |
|---|---|
| GitHub `KIRAN28092001/Purchase-Order-System` | One commit, `README.md` only. This is where the procurement work will live. |
| GitHub `KIRAN28092001/MCA-Tool-Connected` | One commit, `README.md` only. No application code. |
| GitHub `KIRAN28092001/Tool-Connected` | One commit, `README.md` only. No application code. |
| Supabase project `hyhethckkwzwihjjyeif` (us-east-1, Postgres 17) | The live MCA Tool backend: schema, functions, policies, storage, cron. |

I did not find the MCA Tool frontend source in any repository this session can reach. I can't verify the frontend framework, component library, navigation code, routing or deployment host. Section 10 asks where it lives.

### Backend shape

The MCA Tool is a "thick database" application on Supabase.

- Business logic lives in 69 PL/pgSQL functions in `public`, nearly all `SECURITY DEFINER`. The frontend calls them through PostgREST at `/rest/v1/rpc/<name>`. Examples: `submit_tool_request`, `decide_tool_request`, `checkout_scan`, `initiate_transfer`, `return_tool`.
- Every table in `public` has row level security on. Tables are read through RLS policies; writes mostly go through the RPC functions.
- Every definer function pins `search_path = public`.
- Authentication is Supabase Auth (`auth.users`, 25 users). A trigger, `handle_new_user`, creates the matching `public.profiles` row and handles invitations and self-registration approval.
- Audit trail: triggers call `audit_row_change()` on `projects`, `project_members`, `profiles`, `app_settings`, `parent_tools` and `tool_categories`. Functions call `log_audit(...)` for business events. Both write to `public.audit_logs` (453 rows).
- Notifications: `notify()`, `notify_project_leads()`, `notify_role()` and `notify_staff_except_leads()` insert into `public.notifications` (107 rows). An email flag sets `email_status = 'pending'`. There are no edge functions, so something outside the database sends those emails. I couldn't see what.
- Scheduling: one `pg_cron` job runs `run_housekeeping()` every 10 minutes.
- Storage: bucket `evidence` (private, uploads go to a per-user folder) and bucket `tool-images` (public).
- Migrations: 12, from `20261117052432_schema` to `20261216135645_request_alerts_cross_project_transfers`.

### Domain

The MCA Tool today manages tools and equipment: categories, parent tools, individual units with barcode labels, requests and approvals, checkouts, transfers between people and projects, returns, maintenance and pick tickets. It has no purchasing, vendor, budget, invoice or payment data.

### Current data volume

| Table | Rows |
|---|---|
| profiles | 25 (admin 3, inventory_manager 2, project_lead 4, labor 16) |
| projects | 4 |
| project_members | 10 (7 lead, 3 member) |
| tool_units | 138 |
| checkouts | 88 |
| notifications | 107 |
| audit_logs | 453 |

---

## 2. Reusable component inventory

| Existing component | Reuse in procurement | Notes |
|---|---|---|
| `auth.users` + `public.profiles` | Yes, as the only user record | Request Person, PM, Approver, Received By and so on are all `profiles.id`. No second user table. |
| Supabase Auth sessions | Yes | No second login. |
| `public.projects` | Yes, as the only project record | Procurement adds a side table keyed by `project_id` for financial fields. See section 3. |
| `public.project_members` (`member_role = 'lead'`) | Yes, for project access and PM candidates | A project can have several leads today, so procurement needs one designated PM per project. |
| `public.roles` / `profiles.role` | Yes, as the base role | Procurement permissions sit on top in their own tables. See section 4. |
| `is_admin()`, `is_staff()`, `is_project_lead()`, `is_project_member()`, `app_role()` | Yes, inside procurement policies | Already pinned and definer-safe. |
| `public.notify()` | Yes, for every procurement notification | Procurement adds a dedupe key on its own side. |
| `public.notifications` table and bell | Yes | Same table, new `type` values such as `po_submitted`, with `entity_type = 'purchase_order'`. |
| `public.log_audit()` + `public.audit_logs` | Yes | `entity_id` is a uuid, which fits. `unit_id` stays null for procurement rows. |
| `public.audit_row_change()` trigger | Partly | Its project lookup is hard-coded per table. Procurement tables call `log_audit()` from their own functions instead. |
| `public.app_settings` + `setting()` | No, for procurement config | Every signed-in user can read every setting (`settings_read` policy is `true`). Procurement config gets its own tables with their own policies. |
| `evidence` storage bucket | No | Any signed-in user can read any object in it. Procurement documents need project-scoped access. |
| `set_updated_at()` trigger | Yes | |
| `pg_cron` | Yes | For overdue delivery and overdue invoice checks. |
| Frontend design system, navigation, components | Unknown | Source not found. See section 10. |

---

## 3. Database relationship assessment

### Projects

`public.projects` has `id`, `code` (unique), `name`, `description`, `location`, `status` (`planning`, `active`, `on_hold`, `completed`), dates and audit columns.

Gaps against the brief:

- **No job number column.** The current `code` values are department labels: `BIG ISLAND`, `BUILDING DEPARTMENT`, `CIVIL DEPARTMENT`, `MECHANICAL DEPARTMENT`. The job number `24-077` appears inside three project names ("Hilo WWTP - 24-077"). So today one construction job is split into three tool-tracking projects by department. PO numbering needs a real job number, and the PO log needs to decide whether it groups by job or by these department projects.
- **No client, contract value, budget or project manager field.**
- **Several leads per project.** 7 lead memberships across 4 projects.

Proposal: leave `public.projects` untouched and add `procurement.project_profiles (project_id primary key references public.projects)` with `job_number`, `client_name`, `contract_value`, `project_manager_id references public.profiles`, `department`. This keeps the existing tool's table and its audit trigger exactly as they are.

### Users and roles

- `public.roles.id` has a CHECK constraint limited to `admin`, `project_lead`, `labor`, `inventory_manager`. `handle_new_user()` also hard-codes that list.
- The brief names 12 roles (Administrator, President, Vice President, Senior Management, Project Manager, Procurement Manager, Lead Estimator, Junior Estimator, Project Coordinator, Accounting, Approver, Viewer). None of the new ones exist.
- Adding roles to `public.roles` means changing the CHECK constraint and `handle_new_user()`, which touches the existing tool's sign-up path. I recommend against it. Procurement roles go in `procurement.user_roles`, assigned per user, separate from the base role. Section 4 has the detail.
- `profiles` has no department field. The PO "Department" field will be a procurement lookup list.

### Notifications and audit

- `notifications` has no unique key, so the same alert can be inserted twice. Procurement will dedupe on its side with `procurement.notification_keys (key text primary key)` checked before calling `notify()`.
- `audit_logs` has a SELECT policy only. API clients can't update or delete rows. It is append-only through normal application operations, which is what the brief asks for.

### Foreign key style

Existing tables point `created_by`/`updated_by` at `auth.users` and business actors at `public.profiles`. Procurement will point every actor at `public.profiles`.

---

## 4. Proposed procurement architecture

### Placement

Procurement lives in the same Supabase project, so it shares auth, users, projects, notifications and audit. All new objects go in a new Postgres schema, `procurement`.

Why a separate schema:

- Clean rollback: `drop schema procurement cascade` removes the module without touching the tool.
- Name collisions are impossible.
- Grants are explicit.

Cost: PostgREST only serves schemas listed under the project's API settings, so `procurement` has to be added there (Dashboard, Settings, API, Exposed schemas). That is a one-line setting change, and it needs your go-ahead.

### Pattern

I'll follow the pattern the existing tool already uses:

- Tables have RLS with SELECT policies only. `authenticated` has no INSERT, UPDATE or DELETE grants on procurement tables.
- Every write goes through a `SECURITY DEFINER` function with a pinned `search_path`. Each function checks permission first, validates input, does the work in one transaction, writes the audit row and queues notifications.
- Read-heavy screens (dashboard, PO log, project summary) use SQL views or functions that do the aggregation in the database and return one page at a time.

### The four financial domains

These stay separate tables, linked by foreign keys.

| Domain | Tables | Counts toward |
|---|---|---|
| Commitment | `purchase_orders`, `po_revisions`, `po_revision_lines`, `po_line_allocations` | Approved and pending commitments |
| Receipt | `goods_receipts`, `goods_receipt_lines`, `goods_returns`, `goods_return_lines` | Received value, outstanding delivery |
| Invoice | `vendor_invoices`, `invoice_lines`, `credit_notes` | Invoiced, payables |
| Payment | `payments`, `payment_applications` | Paid |

A PO header holds identity (number, project, vendor, requester, PM) and a pointer to its current approved revision. All money and quantities live on revisions. Revision 0 is the original. A revision row is never edited once submitted; a change makes a new revision. Commitment for a PO is the total of its current approved revision, so history can't be double-counted.

### Money rules

- Money columns: `numeric(14,2)`. Unit price: `numeric(14,4)`. Quantity: `numeric(14,4)`. No floating point anywhere, in SQL or in the frontend.
- Line total = round(quantity x unit price, 2) minus line discount. Tax is computed per line and rounded per line, half-up. Header totals are sums of rounded line values, so the document always adds up on paper.
- Freight and additional charges are header-level lines with their own cost code allocation.
- Retainage is tracked on invoices as a held amount. It counts as invoiced and stays in payables until released.
- Credit notes reduce invoiced value. Returns reduce accepted quantity. Neither edits the original record.
- Reconciliation tolerance is configurable (amount and percent). Anything outside it opens a discrepancy record that needs an authorized resolution.

### PO numbering

- `numbering_schemes` holds versioned templates such as `MCA-{JOB}-{SEQ:4}`. Changing the scheme adds a version; old POs keep their numbers.
- `po_sequences (scope_key text primary key, last_value bigint)`. The scope key comes from the policy: `global`, `2026`, or `job:24-077`.
- Allocation is one statement: `insert ... on conflict (scope_key) do update set last_value = po_sequences.last_value + 1 returning last_value`. The row lock serializes concurrent requests, so two users can't get the same number.
- `purchase_orders.po_number` has a unique constraint as a second guard.
- The number is assigned when the draft is first saved. Drafts are voided, never deleted, so numbers are never recycled. Gaps from voided drafts are expected and visible in the log.

### Permissions

- `procurement.permissions`: a fixed list (`po.create`, `po.approve`, `grn.create`, `invoice.record`, `payment.record`, `numbering.configure`, `audit.view` and the rest from Part 8 of the brief).
- `procurement.roles` and `procurement.role_permissions`: the 12 brief roles, editable by an administrator.
- `procurement.user_roles (user_id, role_id)`: who has which procurement role.
- `procurement.has_permission(p_perm text, p_project uuid default null)` is the single check used by every function and policy.
- Project scope: users see procurement data for projects where they are a member, unless they hold a company-wide role (Administrator, President, Vice President, Senior Management, Procurement Manager, Accounting).
- Default mapping at install: existing `admin` users get the procurement Administrator role. Everyone else gets nothing until an administrator assigns a role. Nobody gains financial access by accident.

### Approvals

- `approval_rules`: amount bands with the number of approval levels and who can approve at each level (role, or a named person).
- On submit, the function builds `po_approval_steps` from the rules in force at that moment and stores the snapshot. A later rule change doesn't move a PO that is already in review.
- An approver can't approve a PO they requested. Each step records who decided, when, and the comment.

### Documents and PDFs

- New private bucket `procurement-docs`. Object paths start with the project id. Storage policies call `procurement.can_view_project(...)`.
- Issued PO PDFs are generated server-side by a Supabase Edge Function and stored per revision. A stored PDF is never overwritten.
- Malware scanning: Supabase has no built-in scanner. This needs an outside service. Until one is chosen, uploads are limited to PDF and image types by both MIME type and magic bytes, with a size cap.

### Frontend

Blocked on finding the MCA Tool frontend. If it is a React app on Supabase, procurement becomes a set of routes inside it. Phase 2 below sets the visual system in plain HTML and CSS so it can be ported to whatever the tool uses.

---

## 5. Security assessment

### What is already good

- RLS is on for every `public` table.
- Every definer function pins `search_path`.
- Audit logs can't be changed or deleted by API clients.
- Profile updates are guarded by the `profiles_guard` trigger.

### Findings in the existing tool

These belong to the existing MCA Tool. Procurement won't change them without your approval.

| Finding | Risk | Suggested fix |
|---|---|---|
| Supabase advisor: 47 `SECURITY DEFINER` functions are callable by any signed-in user over `/rest/v1/rpc/`. Most are meant to be (they are the API). Some are internal helpers: `run_housekeeping`, `audit_row_change`, `notify` variants are worth checking. I didn't test what `run_housekeeping` does when a user calls it directly. | Medium | Revoke `execute` from `authenticated` on functions that only cron or triggers should call. |
| `evidence` bucket: any signed-in user can read any file. | Medium | Scope reads to the uploader's projects. |
| `app_settings`: every signed-in user can read every setting. | Low today | Keep secrets out of this table. |
| Leaked password protection is off in Supabase Auth. | Low | Turn it on (Auth settings). |
| `organization_name` setting is "Tool Connected Construction" and `support_email` is `tool-support@example.com`. | Cosmetic | Set the real MCA values. Procurement PDFs will need the real company name and address. |

Advisor references:
- https://supabase.com/docs/guides/database/database-linter?lint=0029_authenticated_security_definer_function_executable
- https://supabase.com/docs/guides/auth/password-security#password-strength-and-leaked-password-protection

### Procurement controls

- Backend authorization in every function through `has_permission()`. Hidden buttons are cosmetic only.
- No direct table writes from the API.
- Idempotency keys on create calls (PO, invoice, payment) so a double-click or retry can't create two records.
- `unique (vendor_id, invoice_number)` blocks duplicate vendor invoices. Near-duplicates (same vendor, amount and date) are flagged for review.
- A payment can't exceed the invoice's open balance without an override permission and a reason.
- Separation of duties: requester can't approve their own PO; the person who records an invoice can't record its payment unless they hold an override.
- All inputs validated in SQL (length, range, enum). Text rendered as text in the UI, never as HTML.
- Rate limiting: Supabase applies limits at the API gateway. Expensive report functions also get a per-user limit inside the database.

---

## 6. Integration dependency map

```
                 Supabase Auth (auth.users)
                          |
                  public.profiles ----------------------------+
                   |      |                                   |
     public.roles -+      +-- procurement.user_roles          |
                          |       |                           |
                          |   procurement.roles               |
                          |   procurement.role_permissions    |
                          |                                   |
  public.projects --------+-- procurement.project_profiles    |
       |                  |      (job number, PM, client,     |
  public.project_members  |       contract value)             |
       (access scope)     |                                   |
                          |                                   |
            procurement.purchase_orders --- procurement.vendors
                 |            |
          po_revisions   po_approval_steps
                 |
          po_revision_lines -- po_line_allocations -- cost_codes
                 |                                     |
          goods_receipt_lines                     project_budgets
                 |                                budget_adjustments
          invoice_lines -- vendor_invoices -- credit_notes
                                |
                          payment_applications -- payments

  Writes to existing objects (insert only, through existing functions):
    procurement.*  --log_audit()-->  public.audit_logs
    procurement.*  --notify()----->  public.notifications

  Storage: procurement-docs bucket (new, private, project-scoped)
  Edge Function: po-pdf (new)
  Cron: procurement.run_daily_checks() (new job)
```

Procurement reads from `profiles`, `projects`, `project_members` and the role helper functions. It inserts into `audit_logs` and `notifications` through the existing functions. It changes no existing table, function, policy or bucket.

---

## 7. Database migration plan

All migrations are additive. Each one lives as a SQL file under `supabase/migrations/` in this repository, is reviewed, and runs first on a non-production database.

| # | Migration | Contents |
|---|---|---|
| P01 | `procurement_schema_and_grants` | Create schema, revoke default privileges, base grants. |
| P02 | `procurement_permissions` | permissions, roles, role_permissions, user_roles, `has_permission()`, `can_view_project()`. Seed the 12 roles. Map existing admins. |
| P03 | `procurement_reference_data` | project_profiles, departments, cost_codes, units of measure, payment terms, settings. |
| P04 | `procurement_vendors` | vendors, contacts, documents, performance records. |
| P05 | `procurement_numbering` | numbering_schemes, po_sequences, `allocate_po_number()`. |
| P06 | `procurement_purchase_orders` | purchase_orders, po_revisions, lines, allocations, status history. |
| P07 | `procurement_approvals` | approval_rules, po_approval_steps, submit and decide functions. |
| P08 | `procurement_receiving` | goods receipts, lines, returns. |
| P09 | `procurement_budgets` | project_budgets, budget_adjustments, threshold alerts, overrides. |
| P10 | `procurement_invoices_payments` | invoices, lines, credit notes, payments, applications. |
| P11 | `procurement_reconciliation` | discrepancy records, tolerance settings, resolution workflow. |
| P12 | `procurement_reporting_views` | Summary views and paged report functions. |
| P13 | `procurement_storage_cron` | `procurement-docs` bucket and policies, daily check job. |

Testing before production:

1. Run every migration on a local Postgres 17 with stand-ins for `auth.users` and the existing `public` objects, plus SQL tests (pgTAP) for each function.
2. Run them on a Supabase branch or a separate dev project. A Supabase branch is billed while it runs.
3. Apply to production only after your sign-off, with a fresh backup taken first.

---

## 8. Development roadmap

| Phase | Output | Done when |
|---|---|---|
| 1. Assessment | This document | You've answered the open decisions. |
| 2. UI/UX blueprint | `docs/design-system.md` and `design/prototype/` | You approve the visual direction. |
| 3. Database and backend | P01 to P07 on a dev database, with tests | Permission tests and concurrent numbering tests pass. |
| 4. Core PO system | Project workspace, PO form, PO log, vendors, PDF | A PO can be drafted, numbered, previewed and printed on dev. |
| 5. Approvals | Approval rules, routing, notifications | Multi-level approval works end to end, with self-approval blocked. |
| 6. Receiving | GRN screens, partial and rejected receipts, returns | Cumulative accepted quantity is right across several deliveries. |
| 7. Budget and cost control | Budgets, cost codes, alerts, overrides | Project figures match hand-checked totals. |
| 8. Revisions | Revision flow and side-by-side compare | Only the current approved revision counts as commitment. |
| 9. Accounting | Invoices, credit notes, payments | Payables match invoices minus payments to the cent. |
| 10. Reconciliation and reports | Discrepancy workflow, exports | Every report figure traces to source rows. |
| 11. Security and QA | Full test pass, advisor clean for procurement | No open high findings. |
| 12. Production | Migrations applied after backup | Your sign-off. |

---

## 9. Risk and rollback plan

| Risk | Mitigation | Rollback |
|---|---|---|
| A migration breaks the existing tool | Procurement changes no existing table, function or policy. Each migration is tested on dev first. | `drop schema procurement cascade`, remove the bucket and cron job. The tool is unaffected. |
| Wrong financial totals | Decimal types only. Rounding defined once. SQL tests compare against hand-worked cases. | Fix forward with a correcting adjustment row. Never edit a posted record. |
| Duplicate PO numbers | Locked sequence row plus a unique constraint. Tested with parallel sessions. | Not needed: the constraint rejects the second insert. |
| Users gain financial access by accident | No procurement role by default except existing admins. | Remove the role row. |
| Frontend can't be found or changed | Phase 2 builds in portable HTML and CSS. | Procurement can ship as its own app on the same Supabase project, with the same login. |
| Supabase branch costs | Most testing on local Postgres. Branch only for final integration. | Delete the branch. |
| Email for notifications isn't wired | Procurement uses the same `send_email` flag as the tool, so it goes wherever the tool's email goes. | In-app notifications still work. |

---

## 10. Open decisions

These need your answer before Phase 3. I've put my recommendation first in each.

1. **Where is the MCA Tool frontend?** I couldn't find it in the three repositories. I need the repository (or the deployed URL and framework) so procurement can live inside the same app and navigation.
2. **Job numbers.** Today `projects.code` holds department names and the job number sits inside the project name. Recommendation: store the job number in `procurement.project_profiles.job_number`, entered once per project by an administrator. Should POs be numbered per job (all three Hilo WWTP department projects share `24-077`) or per tool-tracking project?
3. **Procurement roles.** Recommendation: separate procurement roles on top of the existing four, as described in section 4. The alternative is extending `public.roles`, which touches the tool's sign-up code.
4. **Separate `procurement` schema.** Recommendation: yes. It needs one setting added under Supabase API settings (exposed schemas).
5. **Where to test.** Recommendation: local Postgres for development, then a short-lived Supabase branch (billed while it exists) for integration, then production after your sign-off.
6. **Approval thresholds.** The brief gives example bands ($2,500, $10,000, $25,000). I need the real bands and who approves at each.
7. **Company details for PO documents.** Legal name, address, phone, logo file and standard PO terms and conditions.
8. **Malware scanning.** Which service, if any, MCA already uses. Until then, uploads are limited to PDF and image files.
