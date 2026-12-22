# Security and QA review

Phase 11 of the roadmap. I reviewed the database, the two Edge Functions and the web app, checked the live project, and ran the full test suites. Reviewed on December 22, 2026, against the procurement project only. The MCA Tool project wasn't touched.

## Test results

| Suite | What it covers | Result |
|---|---|---|
| Database tests, `supabase/tests/test_01` to `test_12` | PO lifecycle, approvals, receiving, budgets, invoices, payments, reconciliation, documents, reporting, notifications, the email queue, and the security rules below | All pass |
| Concurrency, `supabase/tests/concurrency_numbering.sh` | 40 POs created at the same time from parallel sessions | 40 distinct numbers, no gaps |
| Browser test, `web/e2e/run.sh` | 20 steps through the whole flow as 6 different users, a phone-sized screen, the security policy and framing | All pass. The 4 console errors are expected refusals: a wrong password, an over-receipt, a duplicate invoice number and a fake PDF |
| Supabase security advisor (live) | | Only the expected items, listed under "Accepted" |

## What I checked

| Area | Check | Result |
|---|---|---|
| Row level security | Every table has RLS. No policy is open to everyone or to anon | Pass, locally and live |
| Grants | anon has no table privileges and can run no function. Signed-in users can only read tables; every write goes through a function | Pass, locally and live |
| Functions | All 64 functions a signed-in user can call check who the caller is, directly or through the function they call. Every function pins its search path | Pass |
| Views | All run as the caller (`security_invoker`), so RLS applies | Pass |
| Inactive accounts | An account that isn't active reads nothing from any table or view, except its own profile | Pass (new test) |
| Role matrix | Who can do what is frozen in `test_12_security.sql`, so a change has to be deliberate. The live project matches it | Pass |
| Audit log | Can't be updated, deleted or truncated. Every function that changes data writes to it, except personal notification settings and read marks, and a file upload, which is logged when it completes | Pass |
| Anonymous access (live) | Read every one of the 44 tables and views with the public key, call restricted functions, list the storage bucket, read the API schema | Nothing returned |
| Storage | Private bucket, no write policies, files only through the documents function, signed links last 5 minutes | Pass |
| Uploads | File type checked from content, PDFs with scripts or launch actions refused, 16 MB cap before reading | Pass |
| Edge Functions | `documents` checks the user's token and their access before using the service key. `send-emails` needs the shared secret, compared in constant time | Pass |
| Emails | Subjects can't carry line breaks into mail headers, HTML is escaped, links can only point into the app | Pass |
| Web app | No raw HTML anywhere. CSV export defuses spreadsheet formulas | Pass |
| Dependencies | `npm audit` | 0 known vulnerabilities |
| Secrets | Searched the whole git history for keys, tokens and passwords | None found |
| Sign-up | Public sign-up is off on the live project; administrators add people | Pass |

## Fixed in this review

| Severity | Finding | Fix |
|---|---|---|
| Medium | Passwords needed only 6 characters with no other rule | Live project: at least 10 characters with lower case, upper case and a number. The set-password screen checks the same |
| Medium | The page had no Content Security Policy, and GitHub Pages can't send security headers | The built page carries its own policy: scripts only from the site, connections only to the site and its Supabase project, no plugins, no frames |
| Low | Another site could show the app inside a frame (clickjacking) | The app refuses to run inside a frame and shows a link to open it properly |
| Low | Roles, permissions and departments were readable by any signed-in account, including one not yet activated | Active users only |
| Low | PO void and close reasons had no length limit | 2,000 characters, like every other reason |
| Low | pg_net was installed in the public schema | Moved to the `extensions` schema |

## Open, for you to do

| Severity | Item | What to do |
|---|---|---|
| High | The administrator password was shared in a chat | Change it. The new rule means the old one wouldn't be accepted anyway |
| High | A Supabase access token was pasted in a chat early on | Confirm it was revoked: Supabase account, Access Tokens |
| Medium | There is one administrator and no accounting user. Invoice holds need a second person to release them, and the person who records an invoice can't pay it | Add a second Administrator or an Accounting user |
| Medium | The project is on the Free plan, which has no point-in-time recovery. Phase 12 says migrations go to production after a backup | Upgrade to Pro before relying on it for real money, or take regular `pg_dump` backups |
| Low | Two-step sign-in (TOTP) is enabled in Supabase but the app has no screen to set it up | Worth adding for administrators and accounting |

## Accepted

| Item | Why it's acceptable |
|---|---|
| Leaked password protection is off (advisor warning) | Needs the Supabase Pro plan. It comes with the upgrade above |
| 61 "security definer function executable" warnings | These functions are the app's API. Each one checks permission first, and the tests prove it |
| "RLS enabled, no policy" on `po_sequences` and `report_runs` | On purpose: nobody reads them through the API |
| `rls_auto_enable` has no pinned search path | Supabase's own event trigger, not part of this app, and no user can call it |
| No malware scanner for uploads | Only PDF, PNG, JPEG and WebP are accepted, checked by content, and PDFs with active content are refused |
| The main script is 686 kB (187 kB compressed) | Fine for an internal app on office connections. It can be split per page later |

## Running it again

```bash
PGHOST=<socket dir> PGPORT=<port> supabase/tests/run_local.sh
PGHOST=<socket dir> PGPORT=<port> POSTGREST=<postgrest binary> web/e2e/run.sh
```

`test_12_security.sql` re-checks the RLS, grant, function, view, policy and role rules on every run, so a later change that breaks one fails the tests.
