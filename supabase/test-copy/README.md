# The test copy

| Project | Name | ID | Region |
|---|---|---|---|
| Test | AGENCY OS - TEST | `isoonryhbsllsliazpli` | Singapore |
| Live | AGENCY OS - LIVE | `kpxqjpzilsfsyeusubyb` | — **never used for this work** |

A second Supabase project with **sample data only**, and Vercel previews that use it.
Used to try every database change before it reaches the live app.

**Safety rules for every step**
- Keys and passwords go only into the Supabase or Vercel websites, or your own Terminal app.
  Never into a chat, and never as a `!` command in Claude Code.
- No command links this folder to a project (`supabase link` is never used). Every command
  names the test project's ID, and the scripts refuse the live one (`kpxqjpzilsfsyeusubyb`).

## The files

| File | What it does | Refuses to run when |
|---|---|---|
| `setup.sql` | every migration in `supabase/migrations`, in order, in one transaction; leaves a test-copy marker | the database has **any** table, any of the app's storage buckets, any login, or the marker already |
| `sample-data.sql` | a made-up agency: 6 people, 50 records in groups A and B | the marker is missing, a test login is missing, or the sample data is already loaded |
| `check.sql` | read-only checks; every line should say PASS | the marker is missing |
| `../../scripts/deploy-test-functions.sh` | deploys the 5 Edge Functions the test copy needs | the project ID is missing, invalid, or the live one |

`setup.sql` and `check.sql` are **built from the migrations** by `npm run test-copy:build`.
`npm test` fails if they are out of date, and also proves each refusal on a database that
looks like the live one (`src/lib/testCopy.test.js`).

## Steps

**1. Vercel is already protected.** The two `VITE_SUPABASE_` variables stay as they are
(Production and Preview, saved as Secret). Since commit 15bd0e1, every Vercel build checks
them: production must use the live project, and every preview must **not** use it. A
preview of any branch without its own test values therefore fails to build and never
reaches the live database (`scripts/checkDeployEnv.mjs`).

**2. The test project exists:** AGENCY OS - TEST, `isoonryhbsllsliazpli`, Singapore.

**3. Give the branch `test-copy` its own test values** (Vercel → Settings → Environment
Variables → Add New). Add `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` again, each with
**only Preview** ticked and the branch set to **test-copy**, with the **test** project's values
from its Project Settings → API (the URL, and the key labelled **anon** or **publishable**;
never "service_role" or "secret"). These override the general Preview values for that
branch only. Leave the existing variables untouched.

**4. Set up the database.** In the **test** project: SQL Editor → New query → paste all of
`setup.sql` → Run. It ends with "Setup finished". If it says STOPPED, you are in the wrong
project. Nothing was changed; check the project name at the top.

**5. Add the six test logins.** In the test project: Authentication → Users → Add user →
Create new user. Tick **Auto Confirm User**, so no email is sent. Use one test password, kept
in your password manager:
`test-admin@example.com`, `test-manager@example.com`, `test-staff1@example.com`,
`test-staff2@example.com`, `test-customer1@example.com`, `test-customer2@example.com`.
`example.com` is reserved for examples and never receives mail.

**6. Load the sample data.** SQL Editor → paste `sample-data.sql` → Run. It ends with
"Sample data loaded: 50 records".

**7. Check.** SQL Editor → paste `check.sql` → Run. Every line should say PASS.

**8. Deploy the Edge Functions.** In the Terminal app on your Mac (not in a chat):
`cd ~/.gemini/antigravity-ide/scratch/agency-os`, then `npx supabase login` (a browser
window opens; approve it there), then
`sh scripts/deploy-test-functions.sh isoonryhbsllsliazpli`. If it says Docker is not running,
run it again as `USE_API=1 sh scripts/deploy-test-functions.sh isoonryhbsllsliazpli`.
Add **no** Resend key and **no** Stripe keys: invitation emails then fail with a clear message
instead of reaching anyone, and online payments stay off.

**9. The first preview.** With your approval, Claude pushes the branch `test-copy`, and
Vercel builds a preview of it with the test values from step 3. Its address looks like
`https://<project>-git-test-copy-<team>.vercel.app`.
Send that address (it is not secret). The red TEST bar must be at the top of every page.

**10. Settings that need the preview address.** In the test project:
1. Authentication → URL Configuration: set **Site URL** to the preview address and add
   `https://*-<team>.vercel.app/**` to Redirect URLs.
2. Edge Functions → Secrets: add `APP_SITE_URL` = the preview address.
3. Authentication → Emails → SMTP: set nothing. Supabase's built-in sender delivers only to
   members of your Supabase team, so no real person can be emailed.

**11. Sign in** on the preview as `test-admin@example.com`.

## Edge Functions and sign-in checks

`supabase/config.toml` turns Supabase's own sign-in check (`verify_jwt`) **off** for all 8
Edge Functions, so each one checks the caller in its own code:

| Function | Deployed to the test copy | Its own check |
|---|---|---|
| `manage-auth-settings` | yes | reads the caller's login (`auth.getUser`); only an active admin |
| `manage-staff-invitation` | yes | reads the caller's login; sending, revoking and activating only by an active admin with a verified email; accepting only by the invited email |
| `manage-customer-invitation` | yes | reads the caller's login; sending by an active admin, or by active staff assigned to that client; accepting only by the invited email, from a new or customer account |
| `manage-email-settings` | yes | reads the caller's login; only an active admin |
| `request-link` | yes | public, no login: works only with a valid 64-character link code, through the database's request-link functions |
| `create-checkout-session` | **no** | reads the caller's login; only an active admin |
| `stripe-webhook` | **no** | checks Stripe's signature (`stripe-signature` header) |
| `manage-resend-webhook` | **no** | checks Resend's signature (Svix headers) |

## People in the sample data

| Login | Role |
|---|---|
| `test-admin@example.com` | admin |
| `test-manager@example.com` | staff; manager and reviewer of staff1 and staff2 |
| `test-staff1@example.com`, `test-staff2@example.com` | staff, with work in **both** groups (the "freelancer" of the later two-agency tests) |
| `test-customer1@example.com` | customer of North Star Cafe (group A) |
| `test-customer2@example.com` | customer of Blue Lotus Interiors (group B) |

Every record has `sample_group` A or B. Group B becomes the second agency in the
two-workspace tests (`docs/workspaces-plan.md`, section 5).

## Back up and restore (test copy only)

**Back up** on the preview: Settings → Advanced → **Backup** → **Download backup** (admins
only; the database checks it). One ZIP: `data/*.json` (every record), `records.xlsx`,
`files.json` (the list of stored files), `summary.txt` (counts and money totals) and
`manifest.json`. **Download stored files** saves the files themselves, in ZIP parts of about
200 MB. Logins, passwords, keys, invitations, request link codes and sessions are never in it.

**Restore** into the test project. In the Terminal app on your Mac:
`cd ~/.gemini/antigravity-ide/scratch/agency-os`, then
`node scripts/restore-test-copy.mjs isoonryhbsllsliazpli ~/Downloads/<backup>.zip`.
It writes `restore-<backup>.sql` next to the ZIP and connects to nothing. Then, in the
**test** project: SQL Editor → paste that file → Run (for a large file, use `psql` in your
own Terminal instead). The last result lists each table's rows now and in the backup.

| What | Refuses when |
|---|---|
| `scripts/restore-test-copy.mjs` | the project ID is missing, invalid, or the live one; the backup was made from the live project; the backup is incomplete (a count that does not match its rows, a missing part) |
| the restore SQL it writes | the test-copy marker is missing (the live database has none), or a login the records belong to is missing |

The restore makes each backed-up table exactly what the backup holds: rows not in the
backup are deleted. Logins, invitations, request links and the backup history are left as
they are. It runs in one transaction, with the app's triggers off until it ends.
