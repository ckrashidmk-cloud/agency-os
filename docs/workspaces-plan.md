# Workspaces plan: one shared app for many agencies

Status: **approved in direction** (2026-12-29). Steps 1 to 4 are built and live (2026-12-31).
Steps 5 and 6, and the access-rule speed change, are live (2027-01-01, 7.5). Steps 0b and 7
are built on `feature/workspaces-4` and not run yet (7.6).
Written against
`main` at e5462ff (36 migrations, the last being `20270119000000_task_approval.sql`).

Goal: one shared app and one database. Each agency that signs up gets its own private
**workspace**. Today's agency (Pumpkin) becomes **workspace 1**, with all of today's data,
files, links and numbers working as before.

---

## 1. Rules every step must keep

1. **Every row belongs to exactly one workspace.** Every business table gets a
   `workspace_id` column that is never empty.
2. **The database decides access, from a membership table.** It never relies on a value
   the browser sends. The browser may say *which* of its own workspaces it is working in,
   which only narrows what it sees. It can never widen access. **No membership means no
   access.**
3. **One email can belong to several workspaces**, for example a freelancer working for
   two agencies, or a customer of two agencies. Their role and status are kept per
   workspace.
4. **Per workspace:** record ids, invoice / proposal / receipt / payslip numbers,
   invitations and every "only one of these" rule.
5. **Nothing old breaks:** existing files, request links, portal links, invitation links
   and invoice numbers keep working.
6. **Platform owner:** a separate role that manages workspaces, plans and trials. It can
   **not** read any workspace's business data (clients, money, salaries, files). It is
   separate from being an agency admin **even when the same person holds both**: being
   admin of an agency gives nothing on the platform, and being platform owner gives
   nothing inside an agency. The platform console requires **two-step login**.
7. **No agency in code:** name, logo, domain and sender email come from each workspace's
   settings. No new code may contain "Pumpkin". Today only one test fixture does:
   `src/test/fakeSupabase.js` line 28.
8. **Pages left open during the change** keep working, or ask the person to refresh.
   They never save to the wrong workspace or fail silently.
9. **A shared person's identity belongs to them.** Their login email, name, username and
   photo are changed only by the person. An agency admin changes only that person's
   **membership** in their own agency: role, status, job details and pay. An invitation
   never reveals whether an email already has an account or belongs to another agency.
10. **Speed:** access rules never run the membership check once per row (section 5.4).
11. **Read-only is enforced by the database.** A workspace after its trial or a missed
    payment can read and download its data but cannot save (section 6, D7).
12. **Future features follow the same rules.** Live updates (Supabase Realtime) are not
    used today. Any future chat or live feature must carry `workspace_id` and pass the
    same membership checks and attack tests.

---

## 2. The new building blocks

| New table | What it holds |
|---|---|
| `workspaces` | id (uuid), name, short web address (slug), status (`pending_approval` / `trial` / `active` / `read_only` / `suspended` / `closed`), plan, trial end date, time zone (default Asia/Kolkata), financial-year start month (default April), default currency (default INR), created date |
| `workspace_members` | workspace_id, user_id, role (`admin`, `user` = staff, `customer`), status (`pending` / `active` / `inactive`), customer's client record, joined date. One row per person per workspace |
| `platform_owners` | user ids of the platform owner(s). Checked only by the platform console functions |
| `platform_audit` | every platform-owner action (who, what, when, which workspace) |
| `workspace_domains` | which address opens which workspace (for example `app.pumpk.media` → workspace 1, later `<slug>.<your domain>`). Stored as data, so no code names an agency |
| `support_access` | an agency admin's time-limited grant of read-only support access, and its log, which the agency can read (D9) |

**New database helpers** (all `security definer`, all reading `workspace_members` for the
signed-in person):

- `is_workspace_member(ws)`, `is_workspace_staff(ws)`, `is_workspace_admin(ws)`,
  `is_workspace_customer(ws)`, `workspace_manager_of(ws, person)`.
- `my_workspaces()`: the workspaces the signed-in person belongs to, for the workspace
  picker.
- `my_workspace_ids()`: the same as a list of ids, used by the access rules so the check
  runs **once per query, not once per row** (section 5.4).
- `workspace_writable(ws)`: false when the workspace is `read_only` or `closed`. Every
  rule that allows a save also requires it (D7).
- `is_platform_owner()`: true only for someone in `platform_owners` **and** signed in
  with two-step login (`aal2` in the sign-in token).

**How the browser says which workspace it is in.** Every read sends
`workspace_id = <chosen>`, and every write carries it too. The access rules check that
the row's `workspace_id` is one where the person is an active member with the right role.
A wrong or made-up id returns nothing and saves nothing. The chosen workspace lives in
the page address (`/w/<slug>/…`), so two browser tabs can be in two workspaces at once.

**Addresses are built in one place.** One helper in the app and one in the Edge Functions
(`workspaceUrl(workspace, path)`) builds every link and email address. It gives
`/w/<slug>/…` now. Sub-addresses like `<slug>.<your domain>` can be switched on at launch
by changing that one helper and adding rows to `workspace_domains` (D1).

---

## 3. Inventory: everything that assumes one agency, and how it changes

### 3.1 Tables (21)

| Table | Assumes one agency because… | Change |
|---|---|---|
| `agency_records` (all business records: 43 kinds, from Client, Task and Invoice to User, WorkspaceSettings and StaffSettings) | key is `(entity, record_id)`; every rule reads "is admin", not "admin of which agency" | add `workspace_id`; key becomes `(workspace_id, entity, record_id)`; all rules below gain the workspace |
| `agency_profiles` | holds the person's **role and status** for the one agency; `email` unique | keeps only identity (name, email). Role/status move to `workspace_members`. Email stays unique: it is the login. **Only the person** can change their identity (rule 9) |
| `user_account_profiles` | username unique for everyone; admins may set a person's photo (`admin_set_account_photo`) | stays per person (a login identity), not per workspace. Photo, display name and username are shared across workspaces and **changed only by the person**: `admin_set_account_photo` is removed |
| `staff_invitations` | "one open invitation per email" | add `workspace_id`; unique per `(workspace_id, email)`; accepting adds a membership in that workspace |
| `agency_customer_invitations` | one open per email / per client | add `workspace_id`; uniques per workspace |
| `agency_email_settings` | single row (`id = true`) | one row per workspace (`workspace_id` key); sender name / email / app address per workspace |
| `agency_private_settings` (bank details) | single row | one row per workspace |
| `auth_security_settings` | single row; also drives project-wide sign-in settings | split: **platform** part (Google login, email+password, email verification, which are project-wide in Supabase and set by the platform owner only) and **workspace** part (staff invitations on/off) |
| `auth_security_audit` | admins read everything | add `workspace_id` (empty for platform events); admins read only their workspace's rows |
| `agency_remote_work_settings` | single row | one row per workspace |
| `agency_remote_work_profiles` | one per person | one per person **per workspace** |
| `agency_staff_availability` | one per person | per person per workspace |
| `agency_number_sequences` | key `(kind, year)` | key `(workspace_id, kind, year)`. Workspace 1 keeps its counters, so the next invoice number continues as today |
| `agency_email_activity` | admins read all | add `workspace_id` |
| `client_request_links` | key `client_id` | key `(workspace_id, client_id)`; `code` stays unique for everyone (a link must find its workspace) |
| `request_link_sessions` | by client | add `workspace_id` |
| `notifications` | per recipient | add `workspace_id` (bell shows the current workspace, with counts for the others) |
| *(job details and pay)* | today on the `User` record in `agency_records` | stay on that workspace's `User` record, so each agency keeps its own job title, pay and manager for a shared person |
| `notification_settings` | per person | per person per workspace |
| `task_stage_events`, `task_assignment_history` | task ids alone | add `workspace_id` |
| `stripe_webhook_events` | event ids | stays global (Stripe ids are unique); the event's workspace is read from the checkout's metadata |

### 3.2 Unique rules and indexes (24 indexes, plus 3 unique rules built into tables)

Each **unique** rule below becomes "unique *within a workspace*" by adding `workspace_id`
as its first column. The other indexes gain `workspace_id` first, for speed.

| Index | Today | After |
|---|---|---|
| `agency_records_unique_invoice_number` | invoice number unique everywhere | `(workspace_id, invoice_number)` |
| `agency_records_unique_proposal_number` | same | per workspace |
| `agency_records_unique_receipt_number` | same | per workspace |
| `agency_records_unique_payslip_number` | same | per workspace |
| `agency_records_unique_recurring_expense_period` | per template + month | per workspace |
| `agency_records_one_task_per_request` | per request id | per workspace |
| `agency_records_one_running_timer` | one per person | **stays one per person across all workspaces** (D3). It is kept as a database rule over all workspaces, not per workspace |
| `agency_records_entity_created_at` | | `(workspace_id, entity, created_at)` |
| `staff_invitations_one_open_per_email` | | `(workspace_id, lower(email))` |
| `agency_customer_invitations_one_open_per_email`, `…_per_client_email`, `…_owner_per_client` | | per workspace |
| `agency_profiles_one_customer_owner_per_client` | | moves to `workspace_members (workspace_id, client_record_id)` |
| `user_account_profiles_username_ci_unique` | | unchanged (a login name) |
| `agency_profiles_email_key` (built into the table) | one account per email | unchanged (the login) |
| `client_request_links_code_key` (built in) | link codes unique | unchanged: unique for everyone, so a link finds its workspace |
| `request_link_sessions_job_id_key` (built in) | one session per job | `(workspace_id, job_id)` |
| `agency_email_activity_provider_message_id` | | unchanged (provider ids are unique) |
| `agency_email_activity_created_at`, `auth_security_audit_created_at`, `auth_security_audit_email_message_id` | | add `workspace_id` first |
| `notifications_recipient_latest`, `notifications_recipient_unread`, `notifications_join_repeats` | | add `workspace_id` |
| `request_link_sessions_client_created` | | add `workspace_id` |
| `task_stage_events_task_idx`, `task_stage_events_actor_idx` | | add `workspace_id` |

### 3.3 Access rules (49 policies)

All of them today say "an active agency member / admin / customer". Each will say "an
active **member of this row's workspace** with role X".

- **`agency_records` (8):** `read_active_members`, `insert_member`, `update_member`,
  `admin_delete`, `customer_read`, `customer_insert`, `customer_update`,
  `staff_delete_own_post_media`. Each gains `is_workspace_…(workspace_id)`. Inserts must
  name a workspace the person is an active member of (WITH CHECK). Changing a row's
  `workspace_id` is refused by a trigger.
- **Settings tables (9):** `agency_private_settings_admin_insert / _read / _update`,
  `agency_remote_work_settings_admin_update / _read_member`,
  `auth_security_settings_admin_read`, `agency_email_activity_admin_read`,
  `auth_security_audit_admin_read / _read_own`. These become admin of that workspace.
- **People (6):** `agency_profiles_admin_update / _read_self_or_admin`,
  `user_account_profiles_read_self_or_admin / _update_self`,
  `agency_remote_work_profiles_read_self_or_admin / _update_self`. "Admin" becomes "admin
  of a workspace this person belongs to", **for reading only**. An admin of agency A can
  never see a person who is only in agency B, and can never change any person's login
  email, name, username or photo (rule 9). `agency_profiles_admin_update` is replaced by
  rules on `workspace_members` (role, status) and the workspace's `User` record (job
  details, pay).
- **Availability (2):** `agency_staff_availability_read_authorized`,
  `_update_self_or_admin`. Become per workspace.
- **Invitations and links (4):** `staff_invitations_admin_read`,
  `agency_customer_invitations_admin_read / _owner_read`,
  `client_request_links_admin_read`. Become per workspace.
- **Notifications (5):** `notifications_read_own / _mark_own`,
  `notification_settings_read_own / _insert_own / _update_own`. Stay "own", plus the
  workspace column.
- **Task history (1):** `task_stage_events_read`. Gains the workspace.
- **File storage (14):** `agency_files_read / _upload / _delete`,
  `agency_customer_files_read / _upload / _delete / _staff_update`,
  `agency_assets_admin_read / _member_upload / _owner_update / _owner_delete`,
  `agency_branding_admin_read / _admin_upload / _admin_delete`. See 3.6.

### 3.4 Database functions (141)

Every one of them either checks the role ("is admin") or finds a related record by id
alone. Both must gain the workspace. Grouped by area:

| Area | Functions | Change |
|---|---|---|
| **Role checks** | `is_agency_admin`, `is_active_agency_member`, `is_active_agency_staff`, `is_active_agency_customer`, `is_agency_manager_of`, `is_agency_team_task_assignment`, `is_agency_resource_assigned`, `is_agency_post_client_assignee`, `is_active_portal_client_owner`, `is_lead_member`, `can_see_lead`, `can_read_record`, `can_read_client_without_post`, `can_read_resource_without_task`, `can_work_on_social_post`, `can_delete_post_media`, `can_approve_task`, `is_self_on_post`, `current_portal_client_id` | take a workspace id; read `workspace_members`. During the change, the old no-argument forms stay and mean "workspace 1", then are removed (step 14) |
| **Numbering** | `next_invoice_number`, `next_proposal_number`, `next_receipt_number`, `next_payslip_number` | count per workspace; prefix, financial year and **time zone** (today fixed to `Asia/Kolkata` in 6 migrations) come from the workspace |
| **Timer** | `start_timer`, `stop_timer`, `switch_timer`, `time_log_new_timer`, `time_log_overlaps`, `time_log_stop_overlaps`, `time_log_clash_text`, `time_log_moment`, `time_log_person`, `time_log_stopped`, `time_log_is_invoiced`, `enforce_time_log_timer_rules`, `enforce_time_log_invoice_rules`, `release_invoiced_time` | one running timer and **no overlapping time per person across all workspaces** (D3). The clash check looks in every workspace, but what it says depends on who asks: **the person** sees which agency and task clashes and when; **any admin** sees only "This person already has time recorded then", with no agency, task or times. `time_log_clash_text` gets the asker as an input and builds the message accordingly |
| **Tasks** | `enforce_task_stage_rules`, `record_task_stage_change`, `has_worked_on_task`, `task_reviewer_unchanged`, `enforce_task_client_access`, `prevent_task_stage_event_changes` | related lookups (time logs, history, the assignee's manager) inside the workspace |
| **Invoices and money** | `enforce_invoice_lock`, `enforce_invoice_payment`, `invoice_payment_total`, `sync_invoice_paid_status`, `sync_invoice_payment_status`, `enforce_recurring_invoice_period`, `enforce_recurring_expense_rules`, `default_currency_for_client`, `enforce_user_pay_fields`, `enforce_payslip_rules`, `prevent_deleting_issued_payslip` | same-workspace lookups; default currency from the workspace |
| **Customer portal** | `portal_branding`, `portal_job_belongs_to_client`, `portal_media_visible`, `portal_post_content`, `portal_post_content_from`, `portal_post_fields`, `portal_post_stage`, `refresh_portal_assignee_labels`, `refresh_portal_job_hours`, `refresh_portal_post`, `sync_portal_billable_hours`, `sync_portal_post`, `sync_portal_service`, `sync_portal_work_item`, `sync_client_from_portal_profile`, `sync_client_portal_profile`, `client_portal_statuses`, `prepare_customer_job_request`, `prepare_customer_job_delivery`, `prepare_customer_profile_change_request`, `respond_to_customer_job_quote`, `respond_to_portal_post`, `record_quote_answer`, `is_portal_post_response`, `enforce_portal_post_read_only`, `prevent_deleting_portal_client`, `validate_agency_customer_client_link` | the customer's client record is per workspace (`workspace_members`); `portal_branding` reads **that** workspace's logo and name |
| **Social posts and approvals** | `enforce_social_post_approval_rules`, `social_post_field`, `social_post_ready`, `social_post_stage`, `is_locked_social_post`, `is_client_approved_post`, `stamp_whatsapp_post_approval`, `enforce_approval_log_rules`, `enforce_client_approved_media`, `enforce_media_asset_post_lock`, `reset_client_decision_on_resubmit` | same-workspace lookups |
| **Client requests and request links** | `admin_new_request_link`, `admin_request_link`, `admin_set_request_link_enabled`, `new_request_link_code`, `request_link_client`, `request_link_info`, `request_link_start`, `request_link_file_slot`, `request_link_finish`, `request_link_session_job`, `request_link_take_stale_sessions`, `request_plan_used`, `request_task_id`, `request_intake_after_save`, `link_request_task`, `mark_request_delivered`, `add_request_comment`, `enforce_client_intake_admin_only` | the link's `code` finds its workspace; everything it creates goes into that workspace |
| **Leads** | `enforce_lead_rules`, `enforce_lead_activity_rules`, `enforce_lead_value_owner`, `sync_lead_value_owner`, `log_lead_stage` | same-workspace lookups |
| **Clients, projects, staff limits** | `enforce_client_project_staff_limits`, `prevent_self_staff_access_edits`, `same_record_value`, `agency_record_exists`, `private_file_entity` | same-workspace lookups |
| **Notifications** | `agency_records_notify`, `notify_person`, `notification_admins`, `notification_customers`, `notification_uuid`, `my_notifications`, `open_notification` | "the admins" means the admins **of that workspace**; notifications carry the workspace |
| **People and sign-up** | `create_agency_profile_for_auth_user`, `sync_agency_profile_email`, `create_user_account_profile`, `sync_user_account_profile`, `audit_user_account_profile_update`, `admin_set_account_photo`, `is_username_available`, `create_remote_work_profile`, `admin_save_remote_work_profile`, `sync_remote_work_availability` | a new login no longer becomes a pending member of "the" agency. It gets an identity only, and membership comes from creating a workspace or accepting an invitation. `admin_set_account_photo` is removed (rule 9); `sync_agency_profile_email` only follows the person's own change in Supabase Auth |
| **Housekeeping** | `touch_agency_record`, `touch_agency_private_settings`, `touch_remote_work_record`, `agency_missing_schema` | `touch_…` unchanged; `agency_missing_schema` is unchanged but shown only to workspace admins and the platform owner |

### 3.5 Triggers (60)

- **47 on `agency_records`.** These run the functions above, for example
  `…enforce_task_stage_rules`, `…sync_portal_post`, `…notify`, `…touch_updated_at`. None
  needs a new trigger. The functions they call change as in 3.4. One new trigger stops
  `workspace_id` being changed on a saved row.
- **3 on `auth.users`:** `on_auth_user_created_agency_profile`,
  `on_auth_user_created_account_profile`, `on_auth_user_updated_agency_profile`.
  Sign-up creates an identity, not a membership (3.4, "People and sign-up").
- **10 others:** `agency_profiles_validate_customer_client_link` and
  `agency_profile_create_remote_work_profile` move to `workspace_members`. Unchanged:
  `agency_private_settings_touch`, `agency_remote_work_profiles_touch`, `agency_remote_work_settings_touch`, `agency_staff_availability_touch`, `agency_remote_work_profiles_sync_availability`,
  `task_stage_events_read_only`, and the 2 on `user_account_profiles`.

### 3.6 File storage (4 buckets)

| Bucket | Path today | Problem | Change |
|---|---|---|---|
| `agency-files` (private) | `<Entity>/<recordId>/<userId>/<uuid>-<name>`, `account/<userId>/<userId>/…` | record ids will repeat across workspaces | new files: `w/<workspace_id>/<Entity>/<recordId>/…`. **Old paths (no `w/`) are workspace 1**, and the rules read them that way, so stored links keep working |
| `agency-customer-files` (private) | `<jobId>/<userId>/…` | same | new: `w/<workspace_id>/<jobId>/…`; old = workspace 1 |
| `agency-branding` (public) | `branding/<uuid>-<name>` | any admin can delete any logo | new: `w/<workspace_id>/branding/…`; delete/upload only by that workspace's admins; old = workspace 1 |
| `agency-assets` (old, being emptied by `fileMigration.js`) | `<userId>/…` | admins read all | read-only for workspace 1 admins until empty, then removed |

The backup (Part A) lists every stored file, so the step can be checked file by file.

### 3.7 Edge Functions (8, plus shared code) — the riskiest part

They use the **service-role key, which ignores all access rules**. So each one must check
membership itself, against the workspace of the record it touches. It must never trust
the workspace the browser names.

| Function | Change |
|---|---|
| `manage-staff-invitation` | take the workspace; caller must be its admin; invitation and email belong to it; sender from that workspace's email settings; accept = add membership. **The answer is the same whether or not the email already has an account or belongs to another agency** (rule 9), and the email is the same too: "You're invited to join <agency>". An existing account signs in, a new one sets a password, and only the invitee learns which |
| `manage-customer-invitation` | same, for customers, with the same no-reveal rule; the client record must be in that workspace |
| `manage-email-settings` | per-workspace settings row; test email from the shared sender with that agency's name, **reply-to the agency's own email** (D5) |
| `manage-auth-settings` | project-wide sign-in switches → **platform owner only**; per-workspace "staff invitations on/off" stays with workspace admins |
| `manage-resend-webhook` | finds the email activity by provider id, which already gives its workspace. Unchanged apart from the column |
| `request-link` (public, no login) | the link `code` decides the workspace; nothing from the browser does. Rate limits per workspace |
| `create-checkout-session` | **workspace 1 only** at launch (D6): refused for every other workspace. The invoice's workspace goes into the metadata |
| `stripe-webhook` | workspace 1 only; reads the workspace from metadata; refuses an event whose invoice is not in that workspace |
| `_shared/emailUrl.ts` | builds links from `APP_SITE_URL`, one address for all. It becomes the one `workspaceUrl` helper for Edge Functions (section 2) |

### 3.8 Public links and emails

- **Request links** `/r/<code>`: they keep working. The code is unique for everyone and
  maps to its workspace.
- **Portal and invitation links** (`/portal/…`, `/invite/accept`,
  `/portal/invite/accept`, `/auth/callback`, `/reset-password`): links already sent
  carry no workspace. Invitation tokens are looked up, which gives their workspace; old
  portal links send the customer to their only workspace, or to a picker if they have
  several.
- **Emails sent by the app** (Resend: staff invitation, customer invitation, staff
  welcome, test email): one shared sender address, showing the agency's name, with
  **reply-to set to the agency's own email** (D5). Wording and links come from that
  workspace's settings.
- **Emails sent by Supabase Auth** (confirm email, reset password, magic link): there is
  **one template for the whole project**, so it cannot name the agency. It must be neutral
  ("Your Agency OS sign-in link"). The product name comes from **one setting**
  (`PRODUCT_NAME`, "Agency OS" for now, D2), used by the login pages, these emails and the
  browser title.

### 3.9 Scheduled jobs

There are no database cron jobs today. `RecurringRunner.jsx` makes due recurring
invoices and expenses **in an admin's browser**, once per session. This moves to **the server**: a scheduled
job that makes each workspace's due drafts, in that workspace's time zone (D8). It must
work **before a second agency joins** (step 13b). Read-only workspaces are skipped.

### 3.10 Browser caches and stored settings

| Key | Change |
|---|---|
| `__agency_os_branding_cache__` (logo and name) | key per workspace, or one agency's logo would flash on another's page |
| `__agency_os_db__`, `__agency_os_custom_presets__`, `__agency_os_custom_industries__`, `__agency_os_custom_expense_categories__`, `__agency_os_custom_budget_types__` | key per workspace |
| `agency-os.tasks.view`, `agency-os.leads.view`, `agency-os:quick-add-client:<user>`, `agency-os:timer-kept` | key per workspace |
| `__agency_os_chunk_reload__` | unchanged (per browser) |
| In-memory lists (`useLookups`, `sharedLists`, `WorkspaceSettingsContext`, `checkSchemaOnce`) | cleared on switching workspace |

### 3.11 Pages (40)

Most pages read through `src/lib/dataClient.js`, so **one change there** (send and check
`workspace_id`) covers them. These pages have something extra:

- **New:** workspace picker and switcher (header); "Create your workspace" sign-up; a
  platform-owner console (workspaces, plans, trials; no business data).
- **Register / Login / AuthCallback:** sign-up creates a workspace (or joins by
  invitation). Login with several workspaces opens the picker.
- **AcceptInvitation, AcceptCustomerInvitation:** join the inviting workspace.
- **Settings, BrandingSettings, Staff** (single settings records: `WorkspaceSettings`
  read with "first one", `StaffSettings` with `limit 1`): per workspace.
- **Invoices, InvoiceEditor, Proposals, ProposalEditor, Payroll, RecurringInvoices,
  RecurringInvoiceEditor, RecurringExpenses, Statements:** numbering and the time zone
  per workspace.
- **RequestLink** (public), **CustomerJobs, CustomerJobDetail, CustomerContent,
  CustomerProfile:** branding from the right workspace; a customer of two agencies
  chooses.
- **Dashboard, MyDay, TimeTracking, Tasks, Leads, Clients, Projects, Financials,
  FinancialReports, StatusReports, Targets, Services, ContentCalendar, ClientRequests,
  Workflows, WorkflowBuilder:** covered by the data-client change. Their tests run once
  with two workspaces.
- **Login, ForgotPassword, ResetPassword:** neutral branding (`PRODUCT_NAME`) until a
  workspace is known.
- **Settings → payments:** new agencies show their own bank and UPI details on invoices;
  "pay online" stays off for them (D6). Pumpkin's current online payments stay as today.
- **Live updates:** none today (no Supabase Realtime). See rule 12.

### 3.12 Pages left open during the change

- Old pages keep working during the change because every new `workspace_id` column
  starts with **workspace 1 as its default** (steps 3–8). An old page saving without a
  workspace saves into workspace 1, which is correct, since today only workspace 1
  exists.
- The database also gets a minimum app version. Pages older than it get "A new version
  is ready, please refresh" instead of saving (the existing `staleBuild.js` handles
  reloading).
- Only after that do the defaults go (step 14), so an old page can never save without a
  workspace once more agencies exist.

---

## 4. Steps (each can be tested on its own)

Risk: 🟢 low · 🟡 medium · 🔴 **high**. Every step runs first on the test copy (Part B),
with a backup taken first (Part A), and passes the tests of section 5 there before it
runs on the live database.

| # | Step | Risk | Test | Undo |
|---|---|---|---|---|
| 0 | Backup download, restore script, test copy | 🟢 | restore sample data, counts and totals match | — |
| 0b built, not run yet | Remove the automatic rights on live that the migrations never granted (see 4.1). One migration, run on the test project first | 🟡 | on the test project with live's rights copied in: the rights listing matches the migrations exactly, every role test and the app check with each role pass | grant back the removed rights (listed in the migration) |
| 1 | Create `workspaces`, `workspace_members`, `platform_owners`, `platform_audit`, `workspace_domains`, `support_access`. Make workspace 1 with the name from today's settings and `app.pumpk.media` as its address (data, not code). Copy each person's role/status into membership of workspace 1 | 🟢 | the new tables match `agency_profiles` exactly; nothing in the app changes | drop the new tables |
| 2 | Add the `is_workspace_…(ws)`, `my_workspace_ids()`, `workspace_writable(ws)` and `is_platform_owner()` helpers (unused) | 🟢 | two-workspace database tests of the helpers only | drop the functions |
| 3 live | Add `workspace_id` (default workspace 1, not empty) to every table marked "add `workspace_id`" or "one row per workspace" in 3.1 | 🟡 | every row has workspace 1; old pages still save | drop the columns |
| 4 live | Make every unique rule per workspace (3.2): build new indexes alongside, then drop the old | 🟡 | duplicate invoice numbers refused within a workspace, allowed across two | recreate the old indexes. **Only while workspace 1 is the only one with data** |
| 5 live | Change the key of `agency_records` to `(workspace_id, entity, record_id)` and of the settings and sequence tables | 🔴 | the full suite and every database test; record counts before and after | restore the old key. **Only while workspace 1 is the only one with data** |
| 6 live | Make the old role checks read membership (still meaning workspace 1) | 🟡 | the full suite unchanged; every role test passes | restore the old function bodies |
| 7 built, not run yet | Rewrite all 49 access rules to "member of this row's workspace", using `my_workspace_ids()` once per query, and `workspace_writable` on every save | 🔴 | the attack tests (section 5), on PGlite **and** on the test project; the speed test (5.4) | restore the previous rules (kept in the migration) |
| 8 | Make all 141 functions and their triggers stay inside the row's workspace, area by area (timer, tasks, money, portal, posts, requests, leads, notifications, people), **one migration per area**. The timer keeps its across-agencies rule with the privacy rule (D3); people lose the admin's power to change identity (rule 9) | 🔴 | per area: the attack tests for that area | each area's migration restores the previous bodies |
| 9 | Storage: new `w/<workspace>/…` paths and rules; old paths = workspace 1 | 🔴 | open, upload and delete files across two workspaces; every file in the backup list still opens | restore the previous storage rules |
| 10 | Edge Functions check membership, use the workspace's settings, never reveal existing accounts, refuse online payment outside workspace 1 | 🔴 | the function tests, plus invitations and request links across two workspaces, called directly on the test project | deploy the previous versions |
| 11 | App: `dataClient` sends `workspace_id`; workspace in the address; one `workspaceUrl` helper; `PRODUCT_NAME` setting; picker; caches per workspace; minimum-version check | 🟡 | the full suite; manual check with two workspaces in two tabs | revert the app commit (the database still defaults to workspace 1) |
| 12 | Sign-up creates a workspace **waiting for your approval**, behind a switch that is off | 🟡 | sign up on the test copy; the new workspace is empty and sees nothing of workspace 1 | turn the switch off |
| 13 | Platform-owner console (approve agencies, plans, trials, read-only), two-step login required; support access with the agency-visible log | 🟡 | the platform owner reads no business row; without two-step login the console refuses; read-only refuses every save but allows reading and download | remove the page and its functions |
| 13b | Server-side recurring invoices and expenses, per workspace and time zone (D8) | 🟡 | due drafts made once, in the right workspace, with no browser open; read-only workspaces skipped | switch the schedule off; the browser runner still exists until step 14 |
| 14 | Remove the "workspace 1" defaults, the no-argument role checks and the browser recurring runner | 🔴 | the full suite; old pages get "please refresh" | re-add the defaults. **Only while workspace 1 is the only one with data** |
| ⛔ | **POINT OF NO RETURN: you approve the first agency other than Pumpkin (step 15).** From then on, steps 4, 5 and 14 cannot be undone, because two agencies' data would then share one table under per-workspace rules. Problems are fixed forward, never by going back | | **Before it:** a full backup of the live database is taken **and** restored to the test project, with counts and money totals matching (Part A). Steps 1–14 have all passed section 5 on the test project | — |
| 15 | Approve the first new agency; later, open sign-up | 🟡 | that agency's end-to-end check on the live app; the attack tests rerun | suspend that agency (read-only), never undo the steps |

Order matters: no second agency (step 15) until steps 7–14 have passed the attack tests
on the test project.

### 4.1 Step 0b: the automatic rights on live

The live project gives `anon` and `authenticated` automatic rights on four tables that
the test project does not: `agency_profiles`, `agency_records`, `staff_invitations` and
`stripe_webhook_events`. The access rules block them today, but a right that is not
needed is one rule-mistake away from a leak, and in a shared app that leak would cross
agencies. So live should hold exactly what the migrations grant, and nothing more.

What the migrations grant on these four tables (everything else is automatic):

| Table | `authenticated` | `anon` |
|---|---|---|
| `agency_profiles` | read, change | none |
| `agency_records` | read, add, change, delete | none |
| `staff_invitations` | read | none |
| `stripe_webhook_events` | none | none |

`service_role` (the Edge Functions) keeps full access; it is not changed.

1. **List live's rights, read only.** A query of `information_schema.role_table_grants`
   for `anon` and `authenticated` on all 21 tables, run by you in the live project's SQL
   Editor. It changes nothing. Compare it with the same query on the test project.
2. **Write one migration** that revokes from `anon` and `authenticated` every right that
   the migrations above don't grant (including TRUNCATE, REFERENCES and TRIGGER), on those
   four tables and on any other table the comparison shows. It states its grants, as
   every new migration must. It lists the removed rights in a comment, for undo.
3. **Test it on the test project first:** copy live's extra rights onto the test
   project, run the migration, check the rights listing now matches the table above
   exactly, then run every role and access test and the app with each test login
   (admin, manager, staff, customer, signed out, request links, invitations).
4. **Run it on live** only after your approval and a backup (step 0), then list the rights
   again and compare. Undo: grant the rights from the migration's comment back.
5. **Later automatic rights:** also stop live from giving `anon` and `authenticated`
   automatic rights on new tables and functions, so live and the test project behave the
   same. Every new migration already states its own grants (AGENTS.md), so nothing should
   depend on them. This is part of the same migration, and tested the same way.

## 5. The two-workspace attack tests

These are database tests (on PGlite, as `src/lib/taskApprovalDb.test.js` already does)
plus app tests. They run with **agency A and agency B**, each with an admin, staff and a
customer, plus **a freelancer in both** and **a customer of both**.

**Read**
- B's admin lists every kind of record: sees none of A's. Covers all 43 kinds, settings,
  bank details, salaries, payslips, notifications, email activity, the audit log, task
  history, invitations and request links.
- B's staff and customer: the same.
- The freelancer in A sees only A's data, and in B only B's. The data never mixes in one
  list.

**Change**
- B's admin updates or deletes an A record by its real id: 0 rows change, and the app
  shows an error.
- B creates a record that names workspace A: refused.
- B moves its own record into A (changes `workspace_id`): refused.

**Guess ids**
- The same record id exists in both A and B: each sees only its own.
- Calling every database function with A's ids (start a timer on A's task, number an
  invoice, approve A's task, answer A's quote, read A's portal post): refused or empty.

**Files**
- B opens, downloads, uploads to, overwrites or deletes A's files, by guessing paths in
  all 4 buckets (new paths and old ones): refused.
- A customer of both opens only the files of the workspace they are in.

**Search**
- Search, filters, the dashboard, reports and counts in B never include A's rows.

**Links and emails**
- A's request link creates its job in A only, even if the browser names B.
- A's invitation joins A only. Accepting it never adds the person to B.
- Stripe: a payment for A's invoice marks A's invoice only. An event naming another
  workspace is refused.
- Emails from A use A's sender and A's address.

**Numbers**
- A and B can both issue `INV/2026-27/001`. A second `INV/2026-27/001` inside A is
  refused. Workspace 1's next number continues from today's.

**Shared person**
- An admin of A tries to change a shared person's login email, name, username or photo,
  through the app, a direct table call or a function: refused. The person can change
  them, and both agencies see the change.
- A changes the person's role, status, job details and pay in A: B's values stay as
  they are.
- Inviting an email that already has an account, or belongs to B, gives exactly the
  same answer and email as inviting a new one.

**Timer across agencies**
- The freelancer runs a timer in A and starts one in B: refused, and **they** see which
  agency and task clashes.
- Overlapping time entered in B for an hour already recorded in A: refused. B's admin
  sees only "This person already has time recorded then". A test checks that the
  message holds no agency, task or time.

**Read-only workspace**
- A read-only workspace's admin, staff and customer can read and download, and every
  save is refused, including direct table calls, functions, file uploads and Edge
  Functions. Request links show "not accepting requests".

**Platform owner**
- The platform owner lists workspaces, plans and trials, but reads **no** business row,
  file or setting in any workspace. Every action is in `platform_audit`.

**No workspace**
- A logged-in person with no membership sees nothing and saves nothing.

### 5.1 Where the tests run

1. **PGlite** (Postgres inside the test runner, as `src/lib/taskApprovalDb.test.js`
   does today): fast, on every `npm test`. **This is not enough on its own.**
2. **The test project, through the public API, with real logins.** A script signs in as
   each test person (A's admin, staff and customer, B's, the freelancer, the customer of
   both and the platform owner) with the public key only, never the service key, and
   repeats every attack above as:
   - direct table calls (REST: select, insert, update, delete, with filters and guessed
     ids);
   - direct function calls (every function people may call);
   - file calls on all 4 buckets (list, download, signed links, upload, overwrite,
     delete);
   - Edge Function calls, with other workspaces' ids in the request.

   It runs on the test project only. It refuses to start unless the project address is
   the test project's, the same guard as the restore script. It writes a full report,
   and every line must say PASS.

### 5.2 Nothing new without a workspace test

A check reads the real list of **tables, access rules, functions and storage buckets
from the database** (its catalog, not from the migration files). It compares it with the
list the attack tests cover. A new table, rule, function or bucket with no workspace
test **fails the build**. Allowed exceptions (for example `stripe_webhook_events`) are
listed by name, with a reason.

### 5.3 Workspace 1 still works

All of today's tests, plus: every file in the backup list opens, every request link
opens, and the next invoice, proposal, receipt and payslip numbers continue from
today's.

### 5.4 Speed

- Access rules use `workspace_id = any ((select public.my_workspace_ids()))`. The
  `(select …)` makes the database work out the membership **once per query**, not once
  per row. Every table's indexes start with `workspace_id`.
- A test fills a database with **20 agencies and 100,000 records**, with the mix of
  record kinds of today's data. It checks the query plans (no membership check per row)
  and the time of the app's main lists (tasks, invoices, time entries, dashboard). It
  must stay within 20% of the same lists with one agency.

---

## 6. Decisions (made 2026-12-29)

| # | Question | Decision |
|---|---|---|
| D1 | How each agency reaches the app | **Path now** (`/w/<slug>/…`). All addresses are built in one place (section 2), so sub-addresses (`<slug>.<your domain>`) can be switched on at launch once the domain is chosen |
| D2 | Product name where no agency is known | **One setting, `PRODUCT_NAME`, "Agency OS" for now** |
| D3 | Timers for a person in several agencies | **One running timer and no overlapping time per person across all agencies.** Only the person sees which agency and task clashes. Any admin sees only "This person already has time recorded then", with no agency, task or times |
| D4 | Photo and name per agency | **One profile per person**, changed only by the person (rule 9) |
| D5 | Sender emails | **One shared sender** showing the agency's name; **replies go to the agency's own email** |
| D6 | Online payments | **Money never passes through your account.** At launch, online card payments are **off** for new agencies; they show their own bank and UPI details on invoices. Pumpkin's current setup stays. Each agency's own payment account comes later. **Before choosing a provider, check which ones Indian agencies can really join** (open item 7.1) |
| D7 | After a trial ends or a payment is missed | **Read-only**, and they can still download their data. **No automatic blocking or deletion in version 1.** Deletion only on the agency's request, after a warning. **The database enforces read-only** (`workspace_writable`) |
| D8 | Recurring invoices | **On the server**, working **before a second agency joins** (step 13b) |
| D9 | Platform owner support access | **Only when the agency's admin turns it on: read-only, time-limited, every view logged, and the agency can see the log** |
| D10 | Time zone and financial year | **Per agency, India as the default** (Asia/Kolkata, April–March, INR) |
| D11 | New agencies | **You approve each new agency at first**; open sign-up later |
| D12 | Pumpkin's address | **`app.pumpk.media` keeps opening Pumpkin**, stored as data in `workspace_domains`, not in code |

## 7. Open items

### 7.1 Payment providers for Indian agencies (D6)

Before building each agency's own payment account, check, from the providers' own
current terms, which providers an Indian agency can really sign up with, and for each:
who holds the money, the documents needed, fees, UPI support, and whether it supports a
platform connecting many agencies' own accounts. Candidates to check: Razorpay,
Cashfree, PayU, Stripe. Nothing is chosen until this is done.

### 7.2 Backup per workspace

The backup built in Part A (before workspaces exist) saves today's single agency. Once
step 3 adds `workspace_id`, the backup **saves only the admin's own workspace**: it
filters every table, file list and setting by that workspace, and a test checks that a
backup from A contains nothing of B's. The full-database backup before the point of no
return is a separate, platform-level backup.

### 7.3 Left over from steps 1 and 2 (built 2026-12-31 on `feature/workspaces-1`)

Steps 1 and 2 were built with only four tables (`workspaces`, `workspace_members`,
`platform_owners`, `platform_audit`) and six helpers (`is_workspace_member`,
`is_workspace_staff`, `is_workspace_admin`, `is_workspace_customer`,
`workspace_manager_of`, `my_workspaces`), in `20270121000000_workspaces.sql`. Still to do:

| Item | What it is | Belongs to |
|---|---|---|
| `workspace_domains` | which address opens which workspace | step 11, before the app reads the workspace from the address |
| `app.pumpk.media` as workspace 1's address (D12) | a row in `workspace_domains`, data not code | step 11, with `workspace_domains` |
| `support_access` | the agency admin's time-limited grant of read-only support access, and its log (D9) | step 13, with the console |
| `my_workspace_ids()` | the person's workspace ids, checked once per query by the access rules | **built in step 7** (7.6) |
| `workspace_writable(ws)` | false when `read_only` (and when `closed`, `suspended` or `pending_approval`); every save rule requires it (D7) | **built in step 7** (7.6), with the list form `my_writable_workspace_ids()` the rules use |
| `is_platform_owner()` | in `platform_owners` **and** signed in with two-step login (`aal2`) | **built in step 7** (7.6); used by the console in step 13 |

**The workspace name must follow the agency's own Settings.** Today `workspaces.name` is a
copy taken once, from the oldest `WorkspaceSettings` record, when the migration runs.
When an agency changes its name in Settings, `workspaces.name` (and what `my_workspaces()`
shows) must change with it, in the same save. This belongs to step 3, when
`WorkspaceSettings` gets its `workspace_id`, and must work before step 11 shows names in
the workspace picker. Until then, a name changed in Settings is not shown anywhere new,
because nothing reads `workspaces.name` yet.

**The backup must cover only the admin's own workspace before step 12.** Today the backup
reads every row of every table in `backup_tables()`, including all of `workspaces` and
`workspace_members`. That is right while workspace 1 is the only agency, but the moment
step 12 can create a second workspace, one agency's admin could download another's data.
So the per-workspace backup of 7.2 (filter every table, file list and setting by the
admin's workspace, with the two-workspace test) **must be in place before step 12's switch
can be turned on**, not after. The whole-database backup stays a platform-level job.

**Billing is not for members.** Signed-in people may read only `id`, `name` and `slug`
of their workspaces; `plan`, `trial_ends_at`, `status` and the settings are not granted
to them. `my_workspaces()` gives `workspace_status` only to an active admin of that
workspace. Later steps that show billing or trial details must do so through functions
that check `is_workspace_admin` (or the platform owner), never by granting the columns.

**Done in step 3:** the workspace name now follows Settings (trigger
`agency_records_sync_workspace_name`, see 7.4).

### 7.4 Steps 3 and 4 as built (live 2026-12-31)

`20270122000000_workspace_columns.sql` (step 3) and
`20270123000000_workspace_unique_rules.sql` (step 4). Tests:
`src/lib/workspaceColumnsDb.test.js`.

- **17 tables have `workspace_id`**, not empty, default workspace 1, linked to `workspaces`
  with `on delete restrict` (a workspace with rows cannot be removed). Old rows are not
  rewritten (a constant default), so nothing in them changes and no trigger runs.
  Not given one: `agency_profiles`, `user_account_profiles` (identity),
  `auth_security_settings` (to be split, 3.1), `stripe_webhook_events` (global).
  `auth_security_audit.workspace_id` is not empty for now; platform events (step 13) may
  need it to allow empty then.
- **The guard** (`workspace_row_guard()`, trigger `<table>_00_workspace_guard` on all 17):
  a saved row never changes workspace, and until step 7 a browser user (read from the
  sign-in token, so also inside the functions they call) saves, changes and deletes only
  rows of workspace 1. **Step 7 removes this lock** by changing the browser part of that one
  function to "a workspace you are an active member of, and that can be saved to"
  (`is_workspace_member`, `workspace_writable`); the rules then say the same in WITH CHECK.
  The function keeps covering database functions until step 8 makes each check its own
  workspace. The "never move a row" part stays.
- **Unique rules per workspace** under their old names (so error texts are unchanged): the
  4 number rules, recurring-expense period, one task per request, the staff and 3 customer
  invitation rules, and `request_link_sessions_job_id_key` `(workspace_id, job_id)`.
  `agency_records_one_running_timer` stays across all workspaces (D3).
- **Left for later, on purpose:**
  `agency_profiles_one_customer_owner_per_client` moves to `workspace_members` in step 6,
  with the roles. `auth_security_audit_email_message_id` (a GIN index) would need the
  `btree_gin` extension. The 9 speed indexes got a workspace-first copy
  (`<name>_by_workspace`) **next to** the old ones, because no query names a workspace yet;
  **step 14 drops the old ones**.
- Before step 8, a database function that a server-side save in another workspace sets off
  may still make its side rows (for example a portal copy) in workspace 1, because the
  functions do not know about workspaces yet. Only the server can save in another
  workspace before step 7, and nothing does.

### 7.5 Steps 5 and 6 as built (live 2027-01-01)

`20270124000000_workspace_keys.sql` (step 5) and `20270125000000_workspace_roles.sql`
(step 6). Tests: `src/lib/workspaceKeysRolesDb.test.js`.

**Step 5, keys.** New primary keys: `agency_records (workspace_id, entity, record_id)`;
`agency_email_settings`, `agency_private_settings`, `agency_remote_work_settings`
`(workspace_id)`; `agency_number_sequences (workspace_id, kind, year)`;
`agency_staff_availability`, `agency_remote_work_profiles (workspace_id, staff_id)`;
`notification_settings (workspace_id, user_id)`; `client_request_links (workspace_id,
client_id)`; `task_assignment_history (workspace_id, task_id, user_id)`. Each old key is
kept as the unique rule `<table>_old_key`. While those rules exist, a record id, counter,
person or link can be in one workspace only, and the 3 settings tables (still `check (id)`)
hold one row in all. No foreign key points at these keys. With 50,000 records step 5 took
0.56 s on the test database (PGlite).

**Every place that uses an old key, and the step that moves it.** The old unique rules
are dropped **only when this list is empty, and before a second agency is approved
(step 15)**, in one migration with its own check.

| Uses | Where | Moved in |
|---|---|---|
| `on conflict (entity, record_id)` | database functions `create_agency_profile_for_auth_user` (sign-up), `link_request_task`, `mark_request_delivered`, `record_quote_answer`, `refresh_portal_job_hours`, `refresh_portal_post`, `request_intake_after_save`, `sync_client_portal_profile`, `sync_portal_service`, `sync_portal_work_item` | step 8 (people, requests, portal) |
| `on conflict (kind, year)` | `next_invoice_number`, `next_proposal_number`, `next_receipt_number`, `next_payslip_number` | step 8 (money) |
| `on conflict (staff_id)` | `create_remote_work_profile`, `admin_save_remote_work_profile`, `sync_remote_work_availability` | step 8 (people) |
| `on conflict (client_id)` | `admin_new_request_link`, `admin_request_link` | step 8 (requests) |
| `onConflict: "user_id"` | app `src/lib/notifications.js` (notification settings), and every page of the live app left open | step 11 (app), with the minimum-version check so older pages must refresh |
| the backup's keys | `scripts/restoreTestCopy.mjs` restores with the key each backup names: backups made before step 5 name the old keys | when the old rules go, backups from before step 5 restore only through a conversion that adds the workspace (a test must show it) |
| no conflict target (follows the primary key) | app `privateSettingsService.js`; Edge Functions `manage-staff-invitation` and `_shared/staffActivation.ts` upserts on `agency_records` | nothing to move; step 10/11 make them send the workspace |

`on conflict do nothing` with no target (`record_task_stage_change`) works with any key.
The one-off inserts in older migrations (`on conflict (id)` on the settings rows, and so on)
never run again.

**Step 6, roles.** `is_active_agency_member`, `is_agency_admin`, `is_active_agency_staff`,
`is_active_agency_customer`, `current_portal_client_id` and `is_active_portal_client_owner`
read workspace 1's membership, and refuse unless it matches the person's `agency_profiles`
row exactly. The other role checks of 3.4 call these. Still reading `agency_profiles` (to
choose who is notified, or to show a name), moved in step 8: `notify_person`,
`notification_admins`, `notification_customers`, `agency_records_notify`,
`request_intake_after_save`, `client_portal_statuses`, `prevent_deleting_portal_client`,
and the name look-ups in `add_request_comment`, `record_quote_answer`,
`mark_request_delivered`, `stamp_whatsapp_post_approval`, `respond_to_portal_post`,
`time_log_person`, `backup_start`.

**Workspace 1's status.** The old checks ignore it, as before. From step 7 the rules use
`is_workspace_…`, which shut a suspended or closed workspace, admins included. So workspace
1 can be set only to `active` or `trial` (and never removed) unless the same transaction
first runs `select set_config('agency.workspace_one_status', '<status>', true)`. The
platform console (step 13) must keep that rule for workspace 1.

**One owner per client** is now also a rule of `workspace_members`, per workspace. The rule
on `agency_profiles` is dropped when roles stop being edited there.

**Speed of the access rules** (`20270126000000_policy_speed.sql`, run together with steps 5
and 6). After step 6 each role check reads `workspace_members` as well, and the rules
called them once per row: about 1 ms a row on live (966 records read in 965 ms). The
migration rewrites all 52 rules (38 on tables in `public`, 14 on `storage.objects`) so that
every no-argument call is `(select …)`: `is_agency_admin()`, `is_active_agency_staff()`,
`is_active_agency_customer()`, `is_active_agency_member()`, `current_portal_client_id()`
and `auth.uid()`, 147 calls in all. Names, tables, roles, commands and logic stay the same;
functions that take a value from the row are left alone. The old and new text of every
rule is written out in the migration; it stops and changes nothing if a rule on the
database is not exactly the old text (or already the new), if one is missing, or if there
is a rule it does not know. Measured on the test database (PGlite), 5,000 records read by
three people: 7,157 ms before, 23 ms after.

What it does not change: row checks (triggers) on `agency_records` such as
`prevent_self_staff_access_edits` still call `is_agency_admin()` and
`is_active_agency_member()` for each saved row. The app saves one record at a time, so this
matters only to saves of many rows at once (a restore, a bulk change). They are functions,
so step 8 looks at them.

From now on every access rule must write no-argument role checks as `(select …)`
(AGENTS.md, rule 7). **Step 7 follows this**: its rules use
`workspace_id = any ((select public.my_workspace_ids()))` and `(select …)` for every other
no-argument check, and `check.sql` line 32 fails any rule that does not.

### 7.6 Steps 0b and 7 as built (on `feature/workspaces-4`)

`20270127000000_table_rights.sql` (step 0b) and `20270128000000_workspace_rules.sql`
(step 7). Tests: `src/lib/tableRightsDb.test.js`, `src/lib/workspaceRulesDb.test.js`
(with `src/test/twoAgencies.js`). Test-copy check lines 33 and 34.

**Step 0b, rights.** On every table and sequence in public, `anon`, `authenticated` and
`PUBLIC` hold exactly the list in the migration (the same list is `TABLE_RIGHTS` in
`scripts/testCopy.mjs`), column rights included; everything else is taken away,
TRUNCATE, REFERENCES and TRIGGER included. On live that removes the extra rights on
`agency_profiles`, `agency_records`, `staff_invitations`, `stripe_webhook_events` and the
sequence `task_stage_events_id_seq`; on the test project it changes nothing. New tables,
sequences and functions made by `postgres` get no rights for `anon` or `authenticated`,
and new functions no "everyone may run it" right. It stops and changes nothing if public
has a table it does not know. Rights on existing functions are not changed. Not possible
from the SQL Editor: the automatic rights of objects made by `supabase_admin` (Supabase's
own), which the migrations never create.

**Step 7, rules.** Helpers, all per workspace and once per query: `my_workspace_ids()`,
`my_staff_workspace_ids()`, `my_admin_workspace_ids()`, `my_customer_workspace_ids()`,
`my_writable_workspace_ids()` (active or trial), `my_joined_workspace_ids()` (any
membership status: own notifications only), `my_workspace_roles()`, `my_portal_clients()`,
`my_owned_portal_clients()`, `my_admin_people_ids(ws)`, plus `workspace_writable(ws)` and
`is_platform_owner()`. For workspace 1 they also need the agency_profiles match of step 6.
All 38 rules in public were rewritten (36 changed, the two "own" rules of
`workspace_members` and `workspaces` checked and left).

| What | Rule now |
|---|---|
| business rows (`agency_records` and the 16 tables with `workspace_id`) | the row's `workspace_id` is in my list for the role; saves also need it writable |
| helpers that look up another record by id (assigned project/client, post client, lead activity, post media, reviewer unchanged, manager of) | that part of the rule also needs `workspace_id = workspace 1` until step 8 makes the helper workspace-aware. So in another workspace, staff see their own tasks, time, leads and payslips, but not assigned projects or clients, lead activity, or a manager's view, until step 8 |
| customers | the client is the one of their membership in that workspace (`my_portal_clients()`) |
| people (`agency_profiles`, `user_account_profiles`) | self, or an admin of a workspace the person has a membership in. Changing roles: workspace 1's admins only, for workspace 1's people |
| `auth_security_settings`, `backup_runs` | workspace 1's admins only (no real workspace yet; `backup_runs.workspace_id` is the text label `default`) |
| own notifications and their settings | mine, in a workspace where I have a membership of any status (as before: an inactive person still reads their own) |
| platform owner | nothing: no rule names it |

**The lock stays.** `workspace_row_guard()` still refuses browser saves outside workspace 1
(also inside the functions they call). New: they also need workspace 1 to be writable, so
read-only covers the database functions too. **Removing the lock (after steps 8 to 11):**
one migration replaces the browser part of `workspace_row_guard()` with "the row's
workspace is writable and I am a member of it" (or drops that part, since every rule and
every function then checks it), keeping "a saved row never moves" for good.

**One change for workspace 1, on purpose:** an admin no longer reads the account profile of
someone removed from `agency_profiles` (no membership is left). Everything else every kind
of person sees and saves in workspace 1 is exactly as before (tested).

**Speed** (PGlite, 100,002 records in 20 agencies): the main lists (tasks, invoices, time
entries, dashboard) for an admin and for staff took 5 to 13 ms, against 5 to 12 ms for the
same lists with one agency; the membership check ran a few times per query, not per row.

**Storage** is not changed (step 9). Its rules call the workspace 1 checks, so a member of
another workspace only gets nothing from storage (tested).

### 7.7 Not covered yet

- Billing for plans (charging agencies), beyond storing the plan and trial dates.
- Per-workspace storage and email limits.
- Deleting a workspace on request (D7): the warning, the waiting period and the final
  export.
