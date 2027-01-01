# Agency OS: rules for AI coding agents

`CLAUDE.md` points here. These rules apply to every task in this repository.

## Rules

1. **Plan first.** Before changing code, read the relevant files and state a short plan:
   what you will change, in which files, and anything that will behave differently.
   After making changes, show the diff.
2. **No pushes without approval.** Never run `git push` (or merge into `main`, which
   deploys to production through Vercel) until the user has approved that specific push.
   Local edits and local commits are fine when asked for.
3. **No Supabase commands without approval.** Never run `supabase` CLI commands
   (`db push`, `migration`, `functions deploy`, `secrets`, `link`, and so on) or change the
   live database or Edge Functions without the user's approval for that command.
4. **Database before code.** When a change needs a new table, column, policy or function,
   write and get approval for the migration in `supabase/migrations/` first, and have it
   applied, before merging the front-end code that depends on it.
   Every new migration must also add the tables, columns, functions and triggers it creates
   to `REQUIRED_SCHEMA` in `src/lib/schemaCheck.js` (keyed by its file name, at most 200
   items in all), so admins see "Database update needed" when it has not been run.
   Every new migration must also state its own grants: for each table, view, sequence and
   function it creates in `public`, a `grant` or `revoke` naming `service_role`,
   `authenticated` and `anon`. Never rely on Supabase's automatic access: a new project may
   not give any. `src/lib/migrationGrants.test.js` fails a migration that leaves one out.
5. **No merge or push with a new migration until "migration done".** If anything to be
   merged or pushed adds or changes a file in `supabase/migrations/`, never merge into
   `main` and never run `git push` until the user writes the exact words
   **"migration done"**. "push", "yes", "approve" or any other reply is not enough.
   Stop, name each migration file, and wait. This applies to every push, including
   follow-up commits on a branch that already holds an unconfirmed migration.
6. **Never print keys.** Do not read, print or paste `.env` / `.env.*` files, API keys,
   service-role keys, tokens or other secrets, and never commit them. Refer to variables by
   name only (for example `VITE_SUPABASE_URL`).
7. **Access rules call role checks once per query.** In every new or changed access rule
   (policy), in `USING` and `WITH CHECK`, write each role check that takes no value from
   the row as `(select …)`: `(select is_agency_admin())`, `(select is_active_agency_staff())`,
   `(select is_active_agency_customer())`, `(select is_active_agency_member())`,
   `(select current_portal_client_id())`, `(select auth.uid())`, and any new no-argument
   check such as a workspace check. Written bare, Postgres runs them once per row (about
   1 ms a row on the live database). Functions that take a value from the row, such as
   `can_read_record(entity, record_id)`, stay as they are. Step 7 of
   `docs/workspaces-plan.md` follows this; `supabase/test-copy/check.sql` line 32 fails a
   rule that does not.
8. **Every access rule checks the row's workspace.** Since step 7 of
   `docs/workspaces-plan.md`, a rule on a table with `workspace_id` compares it with the
   signed-in person's own list for the role it needs, as `(select …)`:
   `workspace_id = any ((select my_staff_workspace_ids())::uuid[])` (also
   `my_admin_…`, `my_customer_…`, `my_workspace_ids`), and every save also needs
   `my_writable_workspace_ids()`. Never use the workspace 1 checks (`is_agency_admin()`
   and the others of rule 7) in a new rule. A new table or rule needs a two-workspace test
   and an entry in the catalog check in `src/lib/workspaceRulesDb.test.js`, and its rights
   in `TABLE_RIGHTS` (`scripts/testCopy.mjs`); without them the tests fail. New tables and
   functions get no rights for `anon` or `authenticated` automatically (step 0b): state
   each grant.

## Before handing work back

- Run `npm run lint` and `npm run build`; report failures with their output.
- List exactly what changed and what the user should retest.

## Project notes

- Vite + React (JSX), Supabase Auth and Postgres, Tailwind, Radix UI. Dev server:
  http://localhost:5174
- Most business records live in `public.agency_records` (`entity`, `record_id`,
  `payload` jsonb) and are read through `src/lib/dataClient.js` as `db.entities.<Entity>`.
- Route pages are lazy-loaded in `src/App.jsx` with `lazyPage()`; add new pages the same way.
- Pages that load several lists use `loadSettled()` (`src/lib/loadSettled.js`) with
  `LoadFailureBanner`, so one failed list does not blank the page.
- More background for larger features: `AI_AGENT_HANDOFF.md`.
