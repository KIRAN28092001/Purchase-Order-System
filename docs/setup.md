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

Not built yet: budgets, invoices, payments, reconciliation and documents. The web app is in `web/` (see `web/README.md`). See the roadmap in `phase-1-architecture-assessment.md`.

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
- Settings table: company details for PO documents, default tax percent, budget alert thresholds, time zone (`Pacific/Honolulu`).

## Running the tests locally

```bash
PGHOST=<socket dir> PGPORT=<port> supabase/tests/run_local.sh
```

This rebuilds a throwaway local database with a small stand-in for Supabase Auth, applies every migration and runs the lifecycle tests and the 40-connection PO numbering test. Never run `supabase/tests/supabase_stub.sql` against a Supabase project.
