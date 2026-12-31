-- Workspaces, step 4 of docs/workspaces-plan.md: every "only one of these" rule counts
-- within a workspace (section 3.2). Requires 20270122000000_workspace_columns.sql.
--
-- Unique rules made per workspace. Each keeps its name, so anything that recognises it
-- (the app matches one_task_per_request in error text; every save checks error 23505)
-- shows the same message. Each new index is built next to the old one under a temporary
-- name, then the old one is dropped and the new one takes its name.
--   agency_records_unique_invoice_number        (workspace_id, invoice number)
--   agency_records_unique_proposal_number       (workspace_id, proposal number)
--   agency_records_unique_receipt_number        (workspace_id, receipt number)
--   agency_records_unique_payslip_number        (workspace_id, payslip number)
--   agency_records_unique_recurring_expense_period (workspace_id, recurring expense, period)
--   agency_records_one_task_per_request         (workspace_id, request)
--   staff_invitations_one_open_per_email        (workspace_id, lower(email))
--   agency_customer_invitations_one_open_per_client_email (workspace_id, client, lower(email))
--   agency_customer_invitations_one_open_per_email        (workspace_id, lower(email))
--   agency_customer_invitations_one_open_owner_per_client (workspace_id, client)
--   request_link_sessions_job_id_key (a unique rule of the table) (workspace_id, job_id)
-- Every condition (which records, which statuses) is exactly as before.
--
-- Unchanged on purpose:
--   agency_records_one_running_timer stays ONE PER PERSON ACROSS ALL WORKSPACES (D3).
--   user_account_profiles_username_ci_unique, agency_profiles_email_key (logins),
--   client_request_links_code_key (a link must find its workspace),
--   agency_email_activity_provider_message_id (provider ids are unique everywhere).
--   agency_profiles_one_customer_owner_per_client: agency_profiles still decides
--     workspace 1's roles until step 6; the rule moves to workspace_members then.
--   auth_security_audit_email_message_id: a GIN index on the details; adding a column to
--     it needs the btree_gin extension. Left for step 7's speed work.
--
-- Speed indexes get a workspace-first copy NEXT TO the old one (named <old>_by_workspace):
-- today's app and functions do not filter by workspace yet, and a workspace-first index
-- does not help a query without it, so dropping the old ones now would slow every list.
-- The old ones are dropped in step 14, once every query names its workspace.
--   agency_records_entity_created_at, agency_email_activity_created_at,
--   auth_security_audit_created_at, notifications_recipient_latest,
--   notifications_recipient_unread, notifications_join_repeats,
--   request_link_sessions_client_created, task_stage_events_task_idx,
--   task_stage_events_actor_idx
--
-- No ON CONFLICT clause in any function names these indexes (they all name primary keys),
-- so nothing else needs to change.
--
-- Safety: lock_timeout 5s (stops cleanly when the live app is busy); everything is one
-- statement (done completely or not at all); safe to run twice (a rule that already
-- starts with workspace_id is skipped).

do $step4$
declare
  item record;
  current_def text;
  temp_name text;
  missing text;
begin
  perform set_config('lock_timeout', '5s', true);

  select string_agg(t, ', ') into missing
  from unnest(array['agency_records', 'staff_invitations', 'agency_customer_invitations', 'request_link_sessions',
                    'agency_email_activity', 'auth_security_audit', 'notifications', 'task_stage_events']) t
  where not exists (
    select 1 from pg_attribute a
    where a.attrelid = to_regclass('public.' || t) and a.attname = 'workspace_id' and not a.attisdropped);
  if missing is not null then
    raise exception 'Nothing was changed. These tables have no workspace_id yet: %. Run 20270122000000_workspace_columns.sql first.', missing;
  end if;

  -- Unique rules: replaced under the same name.
  for item in
    select * from (values
      ('agency_records_unique_invoice_number', $ddl$create unique index %I on public.agency_records (workspace_id, (payload ->> 'invoice_number'))
         where entity = 'Invoice' and (payload ->> 'invoice_number') ~ '^[A-Z0-9]{1,3}/[0-9]{4}-[0-9]{2}/[0-9]+$'$ddl$),
      ('agency_records_unique_proposal_number', $ddl$create unique index %I on public.agency_records (workspace_id, (payload ->> 'proposal_number'))
         where entity = 'Proposal' and nullif(payload ->> 'proposal_number', '') is not null$ddl$),
      ('agency_records_unique_receipt_number', $ddl$create unique index %I on public.agency_records (workspace_id, (payload ->> 'receipt_number'))
         where entity = 'Income' and (payload ->> 'receipt_number') ~ '^[A-Z0-9]{1,3}/[0-9]{4}-[0-9]{2}/[0-9]+$'$ddl$),
      ('agency_records_unique_payslip_number', $ddl$create unique index %I on public.agency_records (workspace_id, (payload ->> 'payslip_number'))
         where entity = 'Payslip' and (payload ->> 'payslip_number') ~ '^[A-Z0-9]{1,3}/[0-9]{4}-[0-9]{2}/[0-9]+$'$ddl$),
      ('agency_records_unique_recurring_expense_period', $ddl$create unique index %I on public.agency_records (workspace_id, (payload ->> 'recurring_expense_id'), (payload ->> 'recurring_period'))
         where entity = 'Expense' and nullif(payload ->> 'recurring_expense_id', '') is not null$ddl$),
      ('agency_records_one_task_per_request', $ddl$create unique index %I on public.agency_records (workspace_id, (payload ->> 'job_request_id'))
         where entity = 'Task' and coalesce(payload ->> 'job_request_id', '') <> ''$ddl$),
      ('staff_invitations_one_open_per_email', $ddl$create unique index %I on public.staff_invitations (workspace_id, lower(email))
         where status in ('pending', 'sent')$ddl$),
      ('agency_customer_invitations_one_open_per_client_email', $ddl$create unique index %I on public.agency_customer_invitations (workspace_id, client_record_id, lower(email))
         where status in ('pending', 'sent')$ddl$),
      ('agency_customer_invitations_one_open_per_email', $ddl$create unique index %I on public.agency_customer_invitations (workspace_id, lower(email))
         where status in ('pending', 'sent')$ddl$),
      ('agency_customer_invitations_one_open_owner_per_client', $ddl$create unique index %I on public.agency_customer_invitations (workspace_id, client_record_id)
         where customer_owner and status in ('pending', 'sent')$ddl$)
    ) as rules(name, ddl)
  loop
    current_def := (select pg_get_indexdef(c.oid) from pg_class c where c.relnamespace = 'public'::regnamespace and c.relname = item.name and c.relkind = 'i');
    continue when current_def ~ 'USING btree \(workspace_id,';
    temp_name := left(item.name, 50) || '_ws_new';
    execute format('drop index if exists public.%I', temp_name);
    execute format(item.ddl, temp_name);
    execute format('drop index if exists public.%I', item.name);
    execute format('alter index public.%I rename to %I', temp_name, item.name);
  end loop;

  -- request_link_sessions: one session per job, within a workspace. The rule keeps its name.
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.request_link_sessions'::regclass and conname = 'request_link_sessions_job_id_key'
      and pg_get_constraintdef(oid) = 'UNIQUE (workspace_id, job_id)') then
    drop index if exists public.request_link_sessions_job_id_ws_new;
    create unique index request_link_sessions_job_id_ws_new on public.request_link_sessions (workspace_id, job_id);
    alter table public.request_link_sessions drop constraint if exists request_link_sessions_job_id_key;
    alter table public.request_link_sessions
      add constraint request_link_sessions_job_id_key unique using index request_link_sessions_job_id_ws_new;
  end if;

  -- Speed indexes: a workspace-first copy next to the old one.
  create index if not exists agency_records_entity_created_at_by_workspace
    on public.agency_records (workspace_id, entity, created_at desc);
  create index if not exists agency_email_activity_created_at_by_workspace
    on public.agency_email_activity (workspace_id, created_at desc);
  create index if not exists auth_security_audit_created_at_by_workspace
    on public.auth_security_audit (workspace_id, created_at desc);
  create index if not exists notifications_recipient_latest_by_workspace
    on public.notifications (workspace_id, recipient_id, updated_at desc);
  create index if not exists notifications_recipient_unread_by_workspace
    on public.notifications (workspace_id, recipient_id) where read_at is null;
  create index if not exists notifications_join_repeats_by_workspace
    on public.notifications (workspace_id, recipient_id, kind, record_entity, record_id) where read_at is null;
  create index if not exists request_link_sessions_client_created_by_workspace
    on public.request_link_sessions (workspace_id, client_id, created_at);
  create index if not exists task_stage_events_task_idx_by_workspace
    on public.task_stage_events (workspace_id, task_id, created_at);
  create index if not exists task_stage_events_actor_idx_by_workspace
    on public.task_stage_events (workspace_id, task_id, actor_id);
end
$step4$;
