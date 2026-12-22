# MCA Procurement

Procurement and purchase order management for MC Aquatic Construction. It runs on its own Supabase project, separate from the MCA Tool.

## Status

- Phase 1 (architecture assessment) and Phase 2 (UI/UX blueprint): done.
- Phase 3 and the Phase 4 backend: users, roles, projects, vendors, PO numbering, purchase orders, revisions and approvals are live in the procurement Supabase project, with tests. See `docs/setup.md`.
- Web app: sign-in, dashboard, projects, purchase orders, approvals, vendors and settings. See `web/README.md`. Live at https://kiran28092001.github.io/Purchase-Order-System/
- Goods received: deliveries, partial deliveries and returns against approved POs, with over-receipt blocked.
- Budgets: a budget per project and cost code, locked as the baseline, changed only through approved adjustments. Committed, pending and received by cost code, with alerts at 75%, 90% and 100%.
- Invoices: vendor invoices and credit notes on a PO, matched to what was received and the PO price. A clean match is approved for payment. A mismatch goes on hold until a second person releases or rejects it.
- Payments: one payment to a vendor covers several approved invoices, releases retainage and uses open credit notes. Paid status comes from the payments. The person who recorded an invoice can't pay it.
- Reconciliation: each PO is checked for goods billed but not received, billing past the order or the PO total, and payments past what was billed. Each problem stays open until someone in accounting accepts it with a reason or the records catch up, and a PO can't be closed while one is open. A ledger check per vendor confirms invoiced less paid matches what is open on each document.
- Documents: quotes, delivery slips, invoice scans, proof of payment, W-9s and insurance certificates attached to the record they belong to, in a private bucket. Only PDF, PNG, JPEG and WebP files, checked by their content. A PDF of each approved PO revision is made on the server and stored when the PO is issued or first opened. Nothing stored is ever changed or deleted.
- Reports: projects, vendors, cost codes, a PO register, payables aging, payments and a month-by-month view of committed, received, invoiced and paid. Each covers only projects where you can see the money, links to the POs and vendors behind it, and adds up to the same figures as the rest of the app. CSV export is for roles with report export rights and is written to the audit log.
- Notifications: in the app for approvals, decisions on your POs and budget adjustments, receipts, budget alerts, invoice holds and reconciliation. A reminder job runs every morning at 7 Hawaii time. It covers POs waiting on an approver, approved invoices coming due or past due, vendor insurance and licenses about to expire, and deliveries past their required date. Each person chooses which kinds they get, except approvals. Email copies of the important ones go out through the Gmail account Supabase Auth uses, every 5 minutes, and each person can turn email off per kind.

## Contents

| Path | What it is |
|---|---|
| `docs/phase-1-architecture-assessment.md` | Inspection of the MCA Tool, proposed architecture, security findings, migration plan, roadmap, risks, open decisions |
| `docs/design-system.md` | Colors, type, spacing, layout, badges and chart rules |
| `design/prototype/index.html` | Clickable design blueprint. Open it in a browser. Uses fictional sample data. |
| `design/prototype/preview-dashboard.png` | Dashboard screenshot |
| `docs/setup.md` | What the database contains, dashboard security settings, first administrator, tests |
| `docs/security-qa.md` | Phase 11 security and QA review: what was checked, what was fixed, what is open |
| `docs/production.md` | Go-live checklist, nightly backup, restoring, shipping and undoing changes |
| `supabase/migrations/` | Database migrations, applied in file-name order |
| `supabase/functions/documents/` | Edge Function that checks and stores attached files and makes PO PDFs |
| `supabase/tests/` | Local test harness, lifecycle tests, concurrency test |
| `web/` | The web app, and a local browser test in `web/e2e/` |
