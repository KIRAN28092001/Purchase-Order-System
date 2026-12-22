# Production

Phase 12 of the roadmap. The live Supabase project `nqsnkjsetarnnctsxeha` is the production database, and the site at https://kiran28092001.github.io/Purchase-Order-System/ is the production app.

## Where it stands

Checked on December 22, 2026.

| Check | Result |
|---|---|
| Migrations | The live project has the same 17 migrations as `supabase/migrations`, in the same order |
| Structure | I built a fresh database from the migrations and compared it with live using `supabase/tests/schema_fingerprint.sql`. All 1,374 lines match: every column, constraint, index, function body and grant, policy, trigger, view, setting key and the storage bucket. The two scheduled jobs exist only live, because my local test copy has no pg_cron |
| Scheduled jobs | Email sending runs every 5 minutes and has succeeded every time. The daily reminders run at 7:00 a.m. Honolulu time |
| Edge Functions | `documents` and `send-emails` are active and were deployed from the current code |
| Web app | Built from the current code, with the security policy in place |
| Tests | Database, concurrency and browser tests all pass (see `docs/security-qa.md`) |
| Backups | None yet. The project is on the Free plan, which keeps no backups. The nightly backup below fixes this once it's switched on |
| Data | 1 user, 1 project (PO-301 "Sample Test"), 1 vendor ("Vendor Test") and 2 test POs under review |

## Go-live checklist

Work through this before the first real PO goes out.

1. Change the administrator password. It was shared in a chat.
2. Confirm the Supabase access token pasted in a chat was revoked (Supabase account, Access Tokens).
3. Settings, Company: add the email, phone, address and PO terms. All four are blank now, and they print on every PO.
4. Clean up the test data. Reject or void PO-PO-301-0001 and PO-301-0002, close project PO-301 and deactivate "Vendor Test". Nothing can be deleted, and PO numbers are never reused, so the test numbers stay used.
5. Add the team. At least one more Administrator, and an Accounting user. Invoice holds need a second person, and the person who records an invoice can't pay it.
6. Turn on the nightly backup (next section) and run it once by hand.
7. Decide on the Pro plan. It adds daily backups kept by Supabase, optional point-in-time recovery and leaked password protection.
8. Set up the real projects, budgets and vendors.
9. Sign off.

## Nightly backup

`.github/workflows/backup.yml` runs every night at 3:17 a.m. Honolulu time. It:

1. Dumps the database roles, structure and data with the Supabase CLI.
2. Downloads every stored file (POs, invoices, delivery slips). A database dump only has the file list, not the files.
3. Restores the dump into a temporary database on the runner and counts the POs, so a broken backup fails loudly.
4. Encrypts everything with your passphrase and keeps it for 30 days as a download on the workflow run.

The repository is public. That's why the backup is encrypted and never committed: the data includes everyone's email address and password hash.

To switch it on:

1. In Supabase, open Connect and copy the **Session pooler** connection string. GitHub's runners only have IPv4, and the direct connection is IPv6. Put the database password in it.
2. In GitHub, open the repository's Settings, Secrets and variables, Actions, and add:

   | Secret | Value |
   |---|---|
   | `SUPABASE_DB_URL` | The connection string from step 1 |
   | `BACKUP_PASSPHRASE` | A long random passphrase. Keep a copy in your password manager. Without it the backups can't be opened |
   | `SUPABASE_URL` | `https://nqsnkjsetarnnctsxeha.supabase.co` |
   | `SUPABASE_SERVICE_KEY` | The secret key from Project Settings, API Keys. Needed for the files |

3. GitHub only runs scheduled workflows from the default branch, so this branch has to be merged into `main` first.
4. Actions, Backup, Run workflow. Check that it goes green and the log says "restored".

## Restoring

Restore into a new Supabase project, then point the app at it. Never restore over the live one.

1. Download the backup from the workflow run and open it:

   ```bash
   gpg -d mca-procurement-YYYY-MM-DD-HHMM.tar.gz.gpg | tar -xzf -
   ```

2. Create a new Supabase project and copy its Session pooler connection string.
3. Load the dump:

   ```bash
   psql --single-transaction --variable ON_ERROR_STOP=1 --file backup/roles.sql --file backup/schema.sql --command 'SET session_replication_role = replica' --file backup/data.sql --dbname "<new connection string>"
   ```

4. Upload the files in `backup/storage` to the `procurement-docs` bucket, keeping the paths.
5. Set up the parts that live outside the database, as `docs/setup.md` describes: Auth settings and SMTP, the Edge Functions and their secrets, the two Vault secrets for email and the allowed redirect URL.
6. Rebuild the site with the new project's URL and key and publish it.
7. Compare the new project with the repository using `supabase/tests/schema_fingerprint.sql`.

## Shipping a change

1. Write the migration. Never edit one that's already applied: add a new one.
2. Run the database tests and the browser test locally. Both must pass.
3. Run the backup workflow by hand and wait for it to go green.
4. Apply the migration to the live project, then run `schema_fingerprint.sql` on both databases and diff them.
5. Deploy any changed Edge Function.
6. Build and publish the site.
7. Sign in to the live site and open the pages the change touched.

## Undoing a change

| What | How |
|---|---|
| Site | Revert the last commit on `gh-pages` and push. It's live in about a minute |
| Edge Function | Deploy the previous version from git |
| Migration | Write a new migration that undoes it, and test it the same way. For lost or damaged data, restore the backup into a new project and copy the rows back |
