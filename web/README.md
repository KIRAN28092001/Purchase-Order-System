# MCA Procurement web app

React and TypeScript, built with Vite. It talks to the procurement Supabase project with the public anon key. Every write goes through a database function that checks the user's permissions, so the screens only decide what to show.

## Run it

1. Create `web/.env.local` (it is git-ignored):

   ```
   VITE_SUPABASE_URL=https://<project ref>.supabase.co
   VITE_SUPABASE_ANON_KEY=<anon / publishable key>
   ```

   Both are in the Supabase dashboard under Project Settings, API. The anon key is meant to be public. Never put the service role key here.

2. Install and start:

   ```bash
   cd web && npm install && npm run dev
   ```

3. `npm run build` writes a static site to `web/dist`. To serve it under a sub-path, set `BASE_PATH`, for example `BASE_PATH=/Purchase-Order-System/ npm run build` for GitHub Pages (the path is case-sensitive), then copy `dist/index.html` to `dist/404.html`. Any static host works. Send every path to `index.html` so links like `/purchase-orders/<id>` load. In Supabase, Authentication, URL Configuration, set the site URL to where it's hosted so password reset links come back to it.

## Where it's hosted

https://kiran28092001.github.io/Purchase-Order-System/ serves the `gh-pages` branch, which holds only the built site. To update it, build with `BASE_PATH=/Purchase-Order-System/`, copy `index.html` to `404.html` and to `sign/index.html`, add an empty `.nojekyll`, and replace the branch contents with `dist`. The `sign/index.html` copy lets the subcontractor signing link load with a normal 200 response instead of through the 404 page, which some mail scanners treat as a broken link. Supabase's auth site URL and redirect list point at that address, and open sign-ups are off.

## What's in it

| Screen | What it does |
|---|---|
| Sign in | Email and password, password reset. No self sign-up: an administrator adds people. |
| Dashboard | Committed, pending approval, open POs and drafts across the projects you can see; your approval queue; recent POs |
| Projects | List, create and edit (project.manage), members, PO log and committed against contract. Budget by cost code: draft, lock, request and approve adjustments |
| Purchase orders | Filterable list, create and edit drafts with a live total, detail with revisions, approval steps, history, print |
| Work orders | Per-job work orders for subcontractors (`WO-<job>-<seq>`): list, create and edit drafts, a check that the subcontractor's W-9, insurance and license are on file and current, sending for signature, recall, void and complete. Sent and signed work orders count against the budget |
| Signing page | `/sign#<token>`, public, no sign-in. The subcontractor reviews the work order, signs (typed name and drawn signature) or declines, and downloads the signed PDF |
| Approvals | POs whose current level you can decide. On a PO, a budget check shows what it does to each cost code's budget (a warning, never a block) |
| Receiving | POs waiting for delivery and recent receipts. On a PO: receive goods by line (partial is fine), record returns with a reason, void a receipt entered in error |
| Invoices | Invoices on hold, approved for payment, past due and retainage held. On a PO: record an invoice or credit note (prefilled from what was received), see why one is on hold, release, reject or void it |
| Payments | Open to pay, past due, retainage held and paid this month. Record a payment to a vendor across several invoices, with retainage releases and open credits. Void a payment entered in error |
| Reconciliation | Open items with the reason each PO doesn't add up, accepting one with a reason, the four figures per PO with what is received and not billed and a Close button once a PO is ready, vendor balances with the ledger check, and the history of accepted and cleared items. A PO with open items shows them at the top |
| Documents | On a PO: a PO PDF button, and every file on the PO, its receipts and its invoices, with Attach file and Remove. On a payment and a vendor: their own files. Files open in a new tab through a link that lasts 5 minutes |
| Reports | Projects, vendors, cost codes, PO register, payables aging (by vendor or every document), payments and monthly. Filters by project, vendor, status and dates sit above each report and are kept in the link. Monthly has a line chart of the four figures to date with a table of the same numbers. Export CSV for roles with report export rights |
| Notifications | Every notification with unread and kind filters, mark read and mark all read. Settings turns each kind on or off in the app and by email (approvals always in the app). Administrators also see whether emails are going out. The bell shows the latest 15 and the real unread count, with links to the full list and settings |
| Vendors | List, profile, create and edit, tax ID, W-9 and insurance dates (vendor.manage only), W-9s, insurance certificates and licenses with expiry dates |
| Settings | Users and roles, approval levels, PO number format, cost codes, company details and terms for the PO PDF |

The live total on the PO form uses the same rounding as the database (half-up to the cent per line). The database recalculates on save and its total is the record.

## Browser test

`web/e2e/run.sh` builds a throwaway local database, runs PostgREST, small fakes of the Supabase auth and storage endpoints, and the documents Edge Function's own code, then walks through the PO flow in Chromium with fake users: sign-in errors, an inactive account, create and submit, two approval levels, a budget drafted by the PM and locked by the VP, issue, a budget adjustment requested and approved, a matched invoice and one on hold that a second person releases, a check paying both, the reconciliation page, the stored PO PDF, a delivery slip attached and a fake PDF refused, the reports matching the PO with a CSV export and the monthly chart, the notifications page with a setting saved and everything marked read, the queued emails sent once through a fake mailbox, a revision that leaves the commitment unchanged until approved, admin settings and a phone-sized screen. It never connects to a Supabase project.

```bash
PGHOST=<socket dir> PGPORT=<port> POSTGREST=<path to postgrest 12> web/e2e/run.sh
```
