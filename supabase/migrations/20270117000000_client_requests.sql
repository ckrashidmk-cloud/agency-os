-- Client requests: one page for them, a setting per client, and tasks the
-- database makes by itself.
--
-- Client setting "When this client sends work" (on the Client record, admins only):
--   intake_mode          'task' (straight to task), 'ask' (ask me first; also when
--                        empty) or 'quote' (quote first)
--   intake_staff_id      default staff member (straight to task)
--   intake_project_id    default project, optional
--   intake_days          days to finish when the client gives no date
--   intake_monthly_jobs  jobs included each month, optional (empty: no limit)
-- Customers never get the Client record, and the portal profile copies only its
-- own fields, so none of these reach them.
--
-- RequestIntake (admins only; record_id = the request's id): what happened when
-- the request arrived. outcome is 'task', 'over_plan', 'repeat', 'needs_decision',
-- 'quote_first', 'task_failed', 'project', 'post' or 'not_taken_up'; with task_id,
-- needs_staff, the Indian-time month, repeat, extra ("Extra, not in the plan"),
-- not_now_reason. Customers never get it.
--
-- RequestComment (record_id random): a comment on a request, from the client or
-- from an admin. Customers read their own company's; staff read them as they read
-- requests today. Written only by admins or add_request_comment().
--
-- New request statuses: 'in_progress' and 'not_taken_up'.
--
-- This migration:
--   1. Restates the latest read, insert and update rules (from
--      20270114000000_recurring_expenses.sql) without losing anything, adding
--      'RequestIntake' to the three admin-only lists and 'RequestComment' to the
--      insert and update lists. Restates the latest customer read rule (from
--      20261228100000_portal_posts.sql), adding 'RequestComment'.
--   2. Lets only admins change the client setting.
--   3. A unique index: one task per request, even from two tabs.
--   4. request_intake_after_save(): when a request is submitted (portal, request
--      link, Paste from WhatsApp), decides what happens. Straight to task makes the
--      task (id from the request id, so a retry makes no second one), unless the
--      month's jobs are used up (Indian time) or it looks like a repeat (same title
--      and same non-empty message from the same client within 10 minutes). If
--      making the task fails, the request is still saved as New.
--   5. link_request_task() (admins): a task an admin made for a request.
--      add_request_comment() (the client, or an admin).
--   6. Restates sync_portal_work_item() and prepare_customer_job_delivery() (from
--      20261115000000_customer_portal_release_1.sql) so a task made from a request,
--      with no project, shows on the client's request and can be delivered.
--   7. Restates agency_records_notify() (from 20270116000000_notifications.sql):
--      new requests are announced once by step 4; "Ready to deliver" when a
--      request's task is done; client comments; links open /client-requests.
--   8. Clients without a portal: client_portal_statuses(), record_quote_answer(),
--      mark_request_delivered() and the WhatsApp approval of a post
--      (whatsapp_approval, stamped by the database). Nothing needs a portal.
--
-- Safe to run more than once. Requires 20270116000000_notifications.sql.

-- ---------------------------------------------------------------------------
-- 1. Access rules
-- ---------------------------------------------------------------------------

drop policy if exists agency_records_read_active_members on public.agency_records;
create policy agency_records_read_active_members
  on public.agency_records for select to authenticated
  using (
    public.is_active_agency_staff()
    and (
      public.is_agency_admin()
      or (entity = 'User' and record_id = auth.uid()::text)
      or (
        entity = 'Task'
        and (
          public.is_agency_team_task_assignment(payload ->> 'assigned_to')
          or public.is_agency_team_task_assignment(payload ->> 'reviewer_id')
        )
      )
      or (
        entity = 'Project'
        and public.is_agency_resource_assigned('Project', record_id, auth.uid())
      )
      or (
        entity = 'Client'
        and public.is_agency_resource_assigned('Client', record_id, auth.uid())
      )
      -- Staff assigned to one of the client's posts (from 20261225000000).
      or (
        entity = 'Client'
        and public.is_agency_post_client_assignee(record_id)
      )
      or (
        entity = 'IncentiveTarget'
        and payload ->> 'user_id' = auth.uid()::text
      )
      -- Staff read their own payslips once approved; never drafts (from 20270110000000).
      or (
        entity = 'Payslip'
        and payload ->> 'user_id' = auth.uid()::text
        and payload ->> 'status' in ('approved', 'part_paid', 'paid')
      )
      -- Leads they own or help on; values of leads they own; activity of leads they can see (from 20270112000000).
      or (entity = 'Lead' and public.is_lead_member(payload))
      or (entity = 'LeadValue' and payload ->> 'owner_id' = auth.uid()::text)
      or (entity = 'LeadActivity' and public.can_see_lead(payload ->> 'lead_id'))
      or entity not in (
        'User', 'Task', 'Project', 'Client',
        'Invoice', 'Expense', 'Income', 'Proposal', 'StaffSettings', 'IncentiveTarget',
        'RecurringInvoice', 'ServiceRate',
        -- From 20270110000000.
        'PayrollPerson', 'PayrollRun', 'Payslip', 'SalaryAdvance',
        -- From 20270112000000.
        'Lead', 'LeadValue', 'LeadActivity',
        -- From 20270114000000: admins only.
        'RecurringExpense',
        -- New in 20270117000000: admins only.
        'RequestIntake'
      )
    )
  );

drop policy if exists agency_records_insert_member on public.agency_records;
create policy agency_records_insert_member
  on public.agency_records for insert to authenticated
  with check (
    public.is_active_agency_staff()
    and (
      public.is_agency_admin()
      or (
        entity = 'Task'
        and public.is_agency_team_task_assignment(payload ->> 'assigned_to')
        and (
          nullif(payload ->> 'reviewer_id', '') is null
          or public.is_agency_team_task_assignment(payload ->> 'reviewer_id')
        )
      )
      or (
        entity = 'TimeLog'
        and payload ->> 'user_id' = auth.uid()::text
      )
      -- Staff add leads they own, values of leads they own, and activity on leads they can see (from 20270112000000).
      or (entity = 'Lead' and payload ->> 'owner_id' = auth.uid()::text)
      or (entity = 'LeadValue' and payload ->> 'owner_id' = auth.uid()::text)
      or (
        entity = 'LeadActivity'
        and payload ->> 'by' = auth.uid()::text
        and public.can_see_lead(payload ->> 'lead_id')
      )
      or entity not in (
        'User', 'StaffSettings', 'WorkspaceSettings', 'Workflow', 'WorkflowStage', 'Task',
        'Invoice', 'Expense', 'Income', 'Proposal', 'IncentiveTarget',
        'Service', 'TimeLog',
        'MonthlyPlan', 'Campaign',
        'Project',
        'RecurringInvoice', 'ServiceRate',
        -- From 20270110000000.
        'PayrollPerson', 'PayrollRun', 'Payslip', 'SalaryAdvance',
        -- From 20270112000000.
        'Lead', 'LeadValue', 'LeadActivity',
        -- From 20270114000000: admins only.
        'RecurringExpense',
        -- New in 20270117000000: the request's private record is admins only; comments
        -- are added by admins or through add_request_comment().
        'RequestIntake', 'RequestComment'
      )
    )
  );

drop policy if exists agency_records_update_member on public.agency_records;
create policy agency_records_update_member
  on public.agency_records for update to authenticated
  using (
    public.is_active_agency_staff()
    and (
      public.is_agency_admin()
      or (entity = 'User' and record_id = auth.uid()::text)
      or (
        entity = 'Task'
        and public.is_agency_team_task_assignment(payload ->> 'assigned_to')
      )
      or (
        entity in ('Client', 'Project')
        and public.is_agency_resource_assigned(entity, record_id, auth.uid())
      )
      or (
        entity = 'TimeLog'
        and payload ->> 'user_id' = auth.uid()::text
      )
      -- Staff change leads they own or help on, and values of leads they own. Activity is never changed (from 20270112000000).
      or (entity = 'Lead' and public.is_lead_member(payload))
      or (entity = 'LeadValue' and payload ->> 'owner_id' = auth.uid()::text)
      or entity not in (
        'User', 'StaffSettings', 'WorkspaceSettings', 'Workflow', 'WorkflowStage', 'Task', 'Client', 'Project',
        'Invoice', 'Expense', 'Income', 'Proposal', 'IncentiveTarget',
        'Service', 'TimeLog',
        'MonthlyPlan', 'Campaign',
        'RecurringInvoice', 'ServiceRate',
        -- From 20270110000000.
        'PayrollPerson', 'PayrollRun', 'Payslip', 'SalaryAdvance',
        -- From 20270112000000.
        'Lead', 'LeadValue', 'LeadActivity',
        -- From 20270114000000: admins only.
        'RecurringExpense',
        -- New in 20270117000000: the request's private record is admins only; comments
        -- are added by admins or through add_request_comment().
        'RequestIntake', 'RequestComment'
      )
    )
  )
  with check (
    public.is_active_agency_staff()
    and (
      public.is_agency_admin()
      or (
        entity = 'User'
        and record_id = auth.uid()::text
        and payload ->> 'role' = (select role from public.agency_profiles where id = auth.uid())
      )
      or (
        entity = 'Task'
        and public.is_agency_team_task_assignment(payload ->> 'assigned_to')
        and (
          nullif(payload ->> 'reviewer_id', '') is null
          or public.is_agency_team_task_assignment(payload ->> 'reviewer_id')
        )
      )
      or (
        entity in ('Client', 'Project')
        and public.is_agency_resource_assigned(entity, record_id, auth.uid())
      )
      or (
        entity = 'TimeLog'
        and payload ->> 'user_id' = auth.uid()::text
      )
      -- Staff change leads they own or help on, and values of leads they own. Activity is never changed (from 20270112000000).
      or (entity = 'Lead' and public.is_lead_member(payload))
      or (entity = 'LeadValue' and payload ->> 'owner_id' = auth.uid()::text)
      or entity not in (
        'User', 'StaffSettings', 'WorkspaceSettings', 'Workflow', 'WorkflowStage', 'Task', 'Client', 'Project',
        'Invoice', 'Expense', 'Income', 'Proposal', 'IncentiveTarget',
        'Service', 'TimeLog',
        'MonthlyPlan', 'Campaign',
        'RecurringInvoice', 'ServiceRate',
        -- From 20270110000000.
        'PayrollPerson', 'PayrollRun', 'Payslip', 'SalaryAdvance',
        -- From 20270112000000.
        'Lead', 'LeadValue', 'LeadActivity',
        -- From 20270114000000: admins only.
        'RecurringExpense',
        -- New in 20270117000000: the request's private record is admins only; comments
        -- are added by admins or through add_request_comment().
        'RequestIntake', 'RequestComment'
      )
    )
  );

drop policy if exists agency_records_customer_read on public.agency_records;
create policy agency_records_customer_read
  on public.agency_records for select to authenticated
  using (
    public.is_active_agency_customer()
    and (
      (
        entity in (
          'ClientPortalProfile', 'JobRequest', 'JobWorkItem', 'JobDelivery',
          'JobHoursSummary', 'ClientProfileChangeRequest', 'PortalService',
          -- From 20261228100000.
          'PortalPost',
          -- New in 20270117000000: comments on their own company's requests.
          'RequestComment'
        )
        and payload ->> 'client_id' = public.current_portal_client_id()
      )
      or entity = 'PortalService'
    )
  );

-- ---------------------------------------------------------------------------
-- 2. Only admins change "When this client sends work"
-- ---------------------------------------------------------------------------

create or replace function public.enforce_client_intake_admin_only()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  field text;
begin
  if new.entity <> 'Client' then return new; end if;
  -- Admins and server-side jobs are not limited; customers cannot write clients.
  if auth.uid() is null or public.is_agency_admin() or not public.is_active_agency_staff() then
    return new;
  end if;
  foreach field in array array['intake_mode', 'intake_staff_id', 'intake_project_id', 'intake_days', 'intake_monthly_jobs'] loop
    if not public.same_record_value(new.payload -> field, case when tg_op = 'UPDATE' then old.payload -> field end) then
      raise exception 'Only an administrator can change how this client''s work is handled.' using errcode = '42501';
    end if;
  end loop;
  return new;
end;
$$;

revoke all on function public.enforce_client_intake_admin_only() from public, anon, authenticated;

drop trigger if exists agency_records_enforce_client_intake_admin_only on public.agency_records;
create trigger agency_records_enforce_client_intake_admin_only
before insert or update on public.agency_records
for each row
when (new.entity = 'Client')
execute function public.enforce_client_intake_admin_only();

-- ---------------------------------------------------------------------------
-- 3. One task per request
-- ---------------------------------------------------------------------------

create unique index if not exists agency_records_one_task_per_request
  on public.agency_records ((payload ->> 'job_request_id'))
  where entity = 'Task' and coalesce(payload ->> 'job_request_id', '') <> '';

-- The id of the task made for a request: the same every time.
create or replace function public.request_task_id(job_id text)
returns text
language sql
immutable
as $$
  select md5('request-task:' || job_id)::uuid::text;
$$;

-- Jobs of this month's plan used: requests that became a task, by the month they
-- were submitted (Indian time). Not "Extra, not in the plan", repeats or "Not taken up".
create or replace function public.request_plan_used(target_client text, target_month text)
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select count(*)::integer
  from public.agency_records i
  where i.entity = 'RequestIntake'
    and i.payload ->> 'client_id' = target_client
    and i.payload ->> 'month' = target_month
    and coalesce(i.payload ->> 'task_id', '') <> ''
    and coalesce(i.payload ->> 'extra', 'false') <> 'true'
    and coalesce(i.payload ->> 'repeat', 'false') <> 'true'
    and coalesce(i.payload ->> 'outcome', '') <> 'not_taken_up';
$$;

revoke all on function public.request_task_id(text) from public, anon;
grant execute on function public.request_task_id(text) to authenticated;
-- Counts are for admins (the page counts from RequestIntake); only the database calls this.
revoke all on function public.request_plan_used(text, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. When a request arrives
-- ---------------------------------------------------------------------------

create or replace function public.request_intake_after_save()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  p jsonb := new.payload;
  o jsonb := case when tg_op = 'UPDATE' then old.payload else '{}'::jsonb end;
  actor uuid := auth.uid();
  client_payload jsonb;
  client_name text := 'A client';
  title_text text := coalesce(nullif(trim(p ->> 'title'), ''), 'A request');
  mode text;
  outcome text;
  plan_month text := to_char(now() at time zone 'Asia/Kolkata', 'YYYY-MM');
  plan_limit integer;
  used integer;
  repeat_of text;
  staff_id uuid;
  staff_ok boolean := false;
  default_project text;
  days integer;
  due text;
  new_task text;
  intake jsonb;
  person uuid;
begin
  if new.entity <> 'JobRequest' then return null; end if;

  -- Not a new submission: files added just after saving (Paste from WhatsApp
  -- uploads them then) are copied to the request's task.
  if not (coalesce(p ->> 'status', '') = 'submitted'
    and (tg_op = 'INSERT' or coalesce(o ->> 'status', 'draft') = 'draft'))
  then
    if tg_op = 'UPDATE' and (p -> 'attachments') is distinct from (o -> 'attachments') then
      begin
        update public.agency_records t
        set payload = t.payload || jsonb_build_object('request_files', coalesce(p -> 'attachments', '[]'::jsonb))
        where t.entity = 'Task' and t.payload ->> 'job_request_id' = new.record_id;
      exception when others then
        raise warning 'Request files not copied to the task for %: %', new.record_id, sqlerrm;
      end;
    end if;
    return null;
  end if;

  begin
    -- One request of a client at a time, so two at once are counted and compared right.
    perform pg_advisory_xact_lock(hashtext('request-intake:' || coalesce(p ->> 'client_id', '')));

    select c.payload into client_payload
    from public.agency_records c where c.entity = 'Client' and c.record_id = p ->> 'client_id';
    client_name := coalesce(nullif(client_payload ->> 'company_name', ''), 'A client');
    mode := case when client_payload ->> 'intake_mode' in ('task', 'ask', 'quote') then client_payload ->> 'intake_mode' else 'ask' end;
    outcome := case mode when 'task' then 'task' when 'quote' then 'quote_first' else 'needs_decision' end;

    -- Looks like a repeat: same client, same title and same non-empty message, within 10 minutes.
    if btrim(coalesce(p ->> 'description', '')) <> '' then
      select r.record_id into repeat_of
      from public.agency_records r
      join public.agency_records i on i.entity = 'RequestIntake' and i.record_id = r.record_id
      where r.entity = 'JobRequest'
        and r.record_id <> new.record_id
        and r.payload ->> 'client_id' = p ->> 'client_id'
        and btrim(coalesce(r.payload ->> 'title', '')) = btrim(coalesce(p ->> 'title', ''))
        and btrim(coalesce(r.payload ->> 'description', '')) = btrim(p ->> 'description')
        and (i.payload ->> 'submitted_at')::timestamptz >= now() - interval '10 minutes'
      order by (i.payload ->> 'submitted_at')::timestamptz desc
      limit 1;
    end if;

    if repeat_of is not null then
      outcome := 'repeat';
    elsif mode = 'task' then
      plan_limit := case when coalesce(client_payload ->> 'intake_monthly_jobs', '') ~ '^[0-9]+$'
        then nullif((client_payload ->> 'intake_monthly_jobs')::integer, 0) end;
      if plan_limit is not null then
        used := public.request_plan_used(p ->> 'client_id', plan_month);
        if used >= plan_limit then outcome := 'over_plan'; end if;
      end if;
    end if;

    intake := jsonb_build_object(
      'id', new.record_id,
      'job_id', new.record_id,
      'client_id', p ->> 'client_id',
      'mode', mode,
      'outcome', outcome,
      'month', plan_month,
      'submitted_at', now(),
      'repeat', repeat_of is not null,
      'repeat_of', coalesce(repeat_of, ''),
      'extra', false,
      'task_id', '',
      'needs_staff', false,
      'not_now_reason', ''
    );

    if outcome = 'task' then
      new_task := public.request_task_id(new.record_id);
      staff_id := public.notification_uuid(client_payload ->> 'intake_staff_id');
      staff_ok := staff_id is not null and exists (
        select 1 from public.agency_profiles a
        where a.id = staff_id and a.status = 'active' and a.role in ('admin', 'user')
      );
      default_project := nullif(client_payload ->> 'intake_project_id', '');
      if default_project is not null and not exists (
        select 1 from public.agency_records pr
        where pr.entity = 'Project' and pr.record_id = default_project and pr.payload ->> 'client_id' = p ->> 'client_id'
      ) then
        default_project := null;
      end if;
      days := case when coalesce(client_payload ->> 'intake_days', '') ~ '^[0-9]+$' then (client_payload ->> 'intake_days')::integer end;
      due := coalesce(
        nullif(left(coalesce(p ->> 'deadline', ''), 10), ''),
        case when days > 0 then to_char((now() at time zone 'Asia/Kolkata')::date + days, 'YYYY-MM-DD') end
      );

      -- Saved as the system, not as the person who sent it: a client (or staff
      -- member pasting from WhatsApp) cannot add tasks themselves. The sign-in
      -- comes back below, and by itself if this part fails.
      if actor is not null and not public.is_agency_admin() then
        perform set_config('agency.intake_claims', coalesce(current_setting('request.jwt.claims', true), ''), true);
        perform set_config('agency.intake_sub', coalesce(current_setting('request.jwt.claim.sub', true), ''), true);
        perform set_config('request.jwt.claims', '', true);
        perform set_config('request.jwt.claim.sub', '', true);
      end if;

      insert into public.agency_records (entity, record_id, payload)
      values ('Task', new_task, jsonb_strip_nulls(jsonb_build_object(
        'id', new_task,
        'title', title_text,
        'description', coalesce(p ->> 'description', ''),
        'client_id', p ->> 'client_id',
        'project_id', default_project,
        'status', 'todo',
        'priority', 'medium',
        'assigned_to', case when staff_ok then staff_id::text end,
        'deadline', due,
        'job_request_id', new.record_id,
        'request_files', coalesce(p -> 'attachments', '[]'::jsonb),
        'created_by', '',
        'created_date', now(),
        'updated_date', now(),
        'checklist_json', '[]',
        'subtasks_json', '[]',
        'attachments_json', '[]',
        'comments_json', '[]',
        'activity_json', jsonb_build_array(jsonb_build_object(
          'id', gen_random_uuid(),
          'message', 'Task made from ' || client_name || '''s request',
          'actor_name', 'Client request',
          'created_at', now()
        ))::text
      )))
      on conflict (entity, record_id) do nothing;

      intake := intake || jsonb_build_object('task_id', new_task, 'needs_staff', not staff_ok);

      update public.agency_records
      set payload = payload || jsonb_build_object('status', 'in_progress', 'updated_date', now())
      where entity = 'JobRequest' and record_id = new.record_id;
    end if;

    insert into public.agency_records (entity, record_id, payload)
    values ('RequestIntake', new.record_id, intake)
    on conflict (entity, record_id) do update set payload = excluded.payload, updated_at = now();

    if current_setting('agency.intake_sub', true) is not null and current_setting('agency.intake_sub', true) <> ''
      or coalesce(current_setting('agency.intake_claims', true), '') <> ''
    then
      perform set_config('request.jwt.claims', current_setting('agency.intake_claims', true), true);
      perform set_config('request.jwt.claim.sub', current_setting('agency.intake_sub', true), true);
      perform set_config('agency.intake_claims', '', true);
      perform set_config('agency.intake_sub', '', true);
    end if;

    for person in select * from public.notification_admins() loop
      if outcome = 'task' then
        perform public.notify_person(person, 'new_task_from_client', 'JobRequest', new.record_id, '/client-requests?request=' || new.record_id,
          'New task from ' || client_name || ': ' || title_text,
          case when staff_ok then '' else 'It needs a staff member.' end, actor);
      elsif outcome = 'over_plan' then
        perform public.notify_person(person, 'over_plan', 'JobRequest', new.record_id, '/client-requests?request=' || new.record_id,
          client_name || ' is over this month''s plan', title_text || ' is waiting for you to decide.', actor);
      else
        perform public.notify_person(person, 'client_request', 'JobRequest', new.record_id, '/client-requests?request=' || new.record_id,
          'New request from ' || client_name || ': ' || title_text,
          case when outcome = 'repeat' then 'Looks like a repeat of an earlier request.' else '' end, actor);
      end if;
    end loop;
  exception when others then
    -- The request is saved as New whatever happens here (and the sign-in is back:
    -- settings made in this part are undone with it).
    raise warning 'Client request intake skipped for %: %', new.record_id, sqlerrm;
    begin
      insert into public.agency_records (entity, record_id, payload)
      values ('RequestIntake', new.record_id, jsonb_build_object(
        'id', new.record_id, 'job_id', new.record_id, 'client_id', p ->> 'client_id',
        'mode', coalesce(mode, 'ask'), 'outcome', 'task_failed', 'month', plan_month,
        'submitted_at', now(), 'repeat', false, 'repeat_of', '', 'extra', false,
        'task_id', '', 'needs_staff', false, 'not_now_reason', ''
      ))
      on conflict (entity, record_id) do nothing;
      for person in select * from public.notification_admins() loop
        perform public.notify_person(person, 'client_request', 'JobRequest', new.record_id, '/client-requests?request=' || new.record_id,
          'New request from ' || client_name || ': ' || title_text, 'A task could not be made by itself. Please decide.', actor);
      end loop;
    exception when others then
      raise warning 'Client request note skipped for %: %', new.record_id, sqlerrm;
    end;
  end;
  return null;
end;
$$;

revoke all on function public.request_intake_after_save() from public, anon, authenticated;

drop trigger if exists agency_records_request_intake on public.agency_records;
create trigger agency_records_request_intake
after insert or update of payload on public.agency_records
for each row
when (new.entity = 'JobRequest')
execute function public.request_intake_after_save();

-- ---------------------------------------------------------------------------
-- 5. An admin's task for a request, and comments
-- ---------------------------------------------------------------------------

-- After an admin makes the task (with job_request_id) in the normal task form:
-- the request is In progress and the task counts toward the month's plan.
create or replace function public.link_request_task(target_job_id text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  job jsonb;
  task_row record;
  existing jsonb;
begin
  if not public.is_agency_admin() then
    raise exception 'Only an administrator can make a task from a request.' using errcode = '42501';
  end if;
  select payload into job from public.agency_records where entity = 'JobRequest' and record_id = target_job_id;
  if job is null then
    raise exception 'This request was not found.' using errcode = '23503';
  end if;
  perform pg_advisory_xact_lock(hashtext('request-intake:' || coalesce(job ->> 'client_id', '')));
  select record_id, payload into task_row
  from public.agency_records where entity = 'Task' and payload ->> 'job_request_id' = target_job_id;
  if task_row.record_id is null then
    raise exception 'Make the task first.' using errcode = '23503';
  end if;
  select payload into existing from public.agency_records where entity = 'RequestIntake' and record_id = target_job_id;

  insert into public.agency_records (entity, record_id, payload)
  values ('RequestIntake', target_job_id, coalesce(existing, jsonb_build_object(
      'id', target_job_id, 'job_id', target_job_id, 'client_id', job ->> 'client_id', 'mode', 'ask',
      'month', to_char(coalesce((job ->> 'submitted_at')::timestamptz, now()) at time zone 'Asia/Kolkata', 'YYYY-MM'),
      'submitted_at', coalesce(job ->> 'submitted_at', now()::text), 'repeat', false, 'repeat_of', '',
      'extra', false, 'not_now_reason', ''
    )) || jsonb_build_object(
      'outcome', 'task',
      'task_id', task_row.record_id,
      'needs_staff', coalesce(task_row.payload ->> 'assigned_to', '') = ''
    ))
  on conflict (entity, record_id) do update set payload = excluded.payload, updated_at = now();

  if coalesce(job ->> 'status', '') in ('submitted', 'quoted', 'quote_declined', 'not_taken_up') then
    update public.agency_records
    set payload = payload || jsonb_build_object('status', 'in_progress', 'updated_date', now())
    where entity = 'JobRequest' and record_id = target_job_id;
  end if;
  return task_row.record_id;
end;
$$;

revoke all on function public.link_request_task(text) from public, anon;
grant execute on function public.link_request_task(text) to authenticated;

-- A comment on a request: by the client (their own company's, once sent) or by an
-- admin (a reply the client sees). Staff answer through an admin.
create or replace function public.add_request_comment(target_job_id text, comment_text text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  body text := left(btrim(coalesce(comment_text, '')), 2000);
  job jsonb;
  role_name text;
  author text;
  comment_id text := gen_random_uuid()::text;
begin
  if body = '' then
    raise exception 'Write a comment first.' using errcode = '22023';
  end if;
  select payload into job from public.agency_records where entity = 'JobRequest' and record_id = target_job_id;
  if public.is_active_agency_customer() then
    if job is null or job ->> 'client_id' is distinct from public.current_portal_client_id()
      or coalesce(job ->> 'status', 'draft') = 'draft'
    then
      raise exception 'You can comment only on your own company''s sent requests.' using errcode = '42501';
    end if;
    role_name := 'customer';
    select coalesce(nullif(btrim(full_name), ''), 'Client') into author from public.agency_profiles where id = auth.uid();
  elsif public.is_agency_admin() then
    if job is null then
      raise exception 'This request was not found.' using errcode = '23503';
    end if;
    role_name := 'agency';
    author := 'Our team';
  else
    raise exception 'Only the client or an administrator can comment here.' using errcode = '42501';
  end if;

  insert into public.agency_records (entity, record_id, payload)
  values ('RequestComment', comment_id, jsonb_build_object(
    'id', comment_id,
    'job_id', target_job_id,
    'client_id', job ->> 'client_id',
    'body', body,
    'author_role', role_name,
    'author_name', coalesce(author, 'Client'),
    'created_date', now()
  ));
  return comment_id;
end;
$$;

revoke all on function public.add_request_comment(text, text) from public, anon;
grant execute on function public.add_request_comment(text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 6. The client's work list and deliveries
-- ---------------------------------------------------------------------------

create or replace function public.sync_portal_work_item()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  task_payload jsonb;
  project_id text;
  client_id text;
  job_id text;
  project_payload jsonb;
  assignee_payload jsonb;
  stage_payload jsonb;
  workspace_payload jsonb;
  assignee_role text;
  assignee_label text;
  hide_names boolean;
  work_item jsonb;
begin
  if tg_op = 'DELETE' then
    if old.entity = 'Task' then
      delete from public.agency_records where entity = 'JobWorkItem' and record_id = old.record_id;
    end if;
    return old;
  end if;
  if new.entity <> 'Task' then return new; end if;

  task_payload := new.payload;
  project_id := task_payload ->> 'project_id';
  client_id := task_payload ->> 'client_id';
  select payload into project_payload
  from public.agency_records
  where entity = 'Project' and record_id = project_id;
  client_id := coalesce(client_id, project_payload ->> 'client_id');

  -- New in 20270117000000: a task made from a request belongs to that request.
  select record_id into job_id
  from public.agency_records
  where entity = 'JobRequest'
    and record_id = nullif(task_payload ->> 'job_request_id', '')
    and payload ->> 'client_id' = client_id
  limit 1;

  if job_id is null then
    select record_id into job_id
    from public.agency_records
    where entity = 'JobRequest'
      and payload ->> 'project_id' = project_id
      and payload ->> 'client_id' = client_id
    order by created_at
    limit 1;
  end if;

  if job_id is null then
    delete from public.agency_records where entity = 'JobWorkItem' and record_id = new.record_id;
    return new;
  end if;

  select payload into assignee_payload
  from public.agency_records
  where entity = 'User' and record_id = task_payload ->> 'assigned_to';
  select payload into stage_payload
  from public.agency_records
  where entity = 'WorkflowStage' and record_id = task_payload ->> 'workflow_stage_id';
  select payload into workspace_payload
  from public.agency_records
  where entity = 'WorkspaceSettings'
  order by created_at
  limit 1;

  hide_names := coalesce((workspace_payload ->> 'portal_hide_assignee_names')::boolean, false);
  assignee_role := coalesce(nullif(assignee_payload ->> 'designation', ''), nullif(assignee_payload ->> 'job_role', ''), '');
  assignee_label := case
    when assignee_payload is null then ''
    when hide_names then assignee_role
    else concat_ws(', ', nullif(split_part(coalesce(assignee_payload ->> 'full_name', ''), ' ', 1), ''), nullif(assignee_role, ''))
  end;

  work_item := jsonb_build_object(
    'id', new.record_id,
    'client_id', client_id,
    'job_id', job_id,
    'task_id', new.record_id,
    'title', coalesce(task_payload ->> 'title', ''),
    'description', coalesce(task_payload ->> 'description', ''),
    'status', coalesce(task_payload ->> 'status', 'todo'),
    'stage_label', coalesce(stage_payload ->> 'stage_name', ''),
    'assignee_label', assignee_label,
    'deadline', task_payload ->> 'deadline'
  );

  insert into public.agency_records (entity, record_id, payload)
  values ('JobWorkItem', new.record_id, work_item)
  on conflict (entity, record_id) do update
    set payload = public.agency_records.payload || excluded.payload,
        updated_at = now();
  return new;
end;
$$;

create or replace function public.prepare_customer_job_delivery()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  allowed_fields text[] := array[
    'id', 'created_date', 'updated_date', 'client_id', 'job_id', 'task_id',
    'title', 'description', 'files', 'status'
  ];
  job_payload jsonb;
begin
  if new.entity <> 'JobDelivery' then return new; end if;
  if jsonb_typeof(new.payload) <> 'object' then
    raise exception 'Delivery payload must be an object.'
      using errcode = '22023';
  end if;

  new.payload := coalesce((
    select jsonb_object_agg(field_name, field_value)
    from jsonb_each(new.payload) as fields(field_name, field_value)
    where field_name = any(allowed_fields)
  ), '{}'::jsonb);

  select payload into job_payload
  from public.agency_records
  where entity = 'JobRequest'
    and record_id = new.payload ->> 'job_id';
  if job_payload is null then
    raise exception 'A delivery must belong to an existing customer job.'
      using errcode = '23503';
  end if;
  if length(trim(coalesce(new.payload ->> 'title', ''))) < 1
    or length(new.payload ->> 'title') > 200
    or length(coalesce(new.payload ->> 'description', '')) > 5000
    or jsonb_typeof(coalesce(new.payload -> 'files', '[]'::jsonb)) <> 'array'
  then
    raise exception 'Delivery title, description, or file references are invalid.'
      using errcode = '22023';
  end if;
  if exists (
    select 1
    from jsonb_array_elements(coalesce(new.payload -> 'files', '[]'::jsonb)) as attachment(item)
    where coalesce(item ->> 'key', '') not like (new.payload ->> 'job_id') || '/%'
  ) then
    raise exception 'Delivery files must belong to the associated job.'
      using errcode = '42501';
  end if;
  if coalesce(new.payload ->> 'task_id', '') <> ''
    and not exists (
      select 1
      from public.agency_records task
      where task.entity = 'Task'
        and task.record_id = new.payload ->> 'task_id'
        and (
          task.payload ->> 'project_id' = job_payload ->> 'project_id'
          -- New in 20270117000000: or the task was made from this request.
          or task.payload ->> 'job_request_id' = new.payload ->> 'job_id'
        )
    )
  then
    raise exception 'A task delivery must belong to the request''s task or project.'
      using errcode = '23503';
  end if;

  new.payload := new.payload || jsonb_build_object(
    'id', new.record_id,
    'created_date', case
      when tg_op = 'INSERT' then to_jsonb(now())
      else coalesce(new.payload -> 'created_date', to_jsonb(now()))
    end,
    'client_id', job_payload ->> 'client_id',
    'status', coalesce(new.payload ->> 'status', 'delivered')
  );
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. Notifications
-- ---------------------------------------------------------------------------

create or replace function public.agency_records_notify()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  actor uuid := auth.uid();
  p jsonb := new.payload;
  o jsonb := case when tg_op = 'UPDATE' then old.payload else '{}'::jsonb end;
  is_insert boolean := tg_op = 'INSERT';
  title_text text;
  client_name text;
  person uuid;
  new_people uuid[];
  old_people uuid[];
  month_label text;
  new_stage text;
  old_stage text;
begin
  begin
    -- Tasks -----------------------------------------------------------------
    if new.entity = 'Task' then
      title_text := coalesce(nullif(trim(p ->> 'title'), ''), 'A task');
      person := public.notification_uuid(p ->> 'assigned_to');

      if person is not null and (is_insert or coalesce(o ->> 'assigned_to', '') <> coalesce(p ->> 'assigned_to', '')) then
        perform public.notify_person(person, 'task_assigned', 'Task', new.record_id, '/tasks?task=' || new.record_id,
          'Task assigned to you: ' || title_text, '', actor);
      elsif person is not null and not is_insert then
        if coalesce(o ->> 'deadline', '') <> coalesce(p ->> 'deadline', '') then
          perform public.notify_person(person, 'task_due_changed', 'Task', new.record_id, '/tasks?task=' || new.record_id,
            'Due date changed: ' || title_text,
            case when coalesce(p ->> 'deadline', '') = '' then 'No due date now.' else 'Now due ' || left(p ->> 'deadline', 10) || '.' end, actor);
        end if;
        if coalesce(o ->> 'priority', '') <> coalesce(p ->> 'priority', '') then
          perform public.notify_person(person, 'task_priority_changed', 'Task', new.record_id, '/tasks?task=' || new.record_id,
            'Priority changed: ' || title_text, 'Now ' || coalesce(nullif(p ->> 'priority', ''), 'none') || '.', actor);
        end if;
      end if;

      -- Moved to Review (or a new reviewer while in Review).
      if p ->> 'status' = 'review'
        and (is_insert or coalesce(o ->> 'status', '') <> 'review' or coalesce(o ->> 'reviewer_id', '') <> coalesce(p ->> 'reviewer_id', ''))
      then
        person := public.notification_uuid(p ->> 'reviewer_id');
        if person is not null then
          perform public.notify_person(person, 'review_requested', 'Task', new.record_id, '/tasks?task=' || new.record_id,
            'Please review: ' || title_text, '', actor);
        end if;
        if is_insert or coalesce(o ->> 'status', '') <> 'review' then
          for person in select * from public.notification_admins() loop
            -- The reviewer already has "Please review".
            if person is distinct from public.notification_uuid(p ->> 'reviewer_id') then
              perform public.notify_person(person, 'task_ready_for_review', 'Task', new.record_id, '/tasks?task=' || new.record_id,
                'Ready for review: ' || title_text, '', actor);
            end if;
          end loop;
        end if;
      end if;

      -- New in 20270117000000: a task made from a client's request is done.
      if coalesce(p ->> 'job_request_id', '') <> '' and p ->> 'status' = 'done'
        and (is_insert or coalesce(o ->> 'status', '') <> 'done')
      then
        for person in select * from public.notification_admins() loop
          perform public.notify_person(person, 'ready_to_deliver', 'JobRequest', p ->> 'job_request_id',
            '/client-requests?request=' || (p ->> 'job_request_id'),
            'Ready to deliver: ' || title_text, 'Deliver to the client?', actor);
        end loop;
      end if;

      -- Sent back from Review.
      if not is_insert and o ->> 'status' = 'review' and p ->> 'status' in ('todo', 'in_progress', 'blocked') then
        person := public.notification_uuid(p ->> 'assigned_to');
        if person is not null then
          perform public.notify_person(person, 'task_sent_back', 'Task', new.record_id, '/tasks?task=' || new.record_id,
            'Sent back to you: ' || title_text, 'It needs more work.', actor);
        end if;
      end if;

    -- Posts -------------------------------------------------------------------
    elsif new.entity = 'SocialPost' then
      title_text := coalesce(nullif(trim(p ->> 'title'), ''), 'A post');

      -- Staff put on a post (copywriter, designer, account manager or assignee).
      select coalesce(array_agg(distinct x), '{}') into new_people
      from (select public.notification_uuid(p ->> f) as x from unnest(array['assigned_copywriter', 'assigned_designer', 'account_manager', 'assigned_to']) f) s
      where x is not null;
      select coalesce(array_agg(distinct x), '{}') into old_people
      from (select public.notification_uuid(o ->> f) as x from unnest(array['assigned_copywriter', 'assigned_designer', 'account_manager', 'assigned_to']) f) s
      where x is not null;
      foreach person in array new_people loop
        if not (person = any (old_people)) then
          perform public.notify_person(person, 'post_assigned', 'SocialPost', new.record_id, '/content-calendar?post=' || new.record_id,
            'Post assigned to you: ' || title_text, '', actor);
        end if;
      end loop;

      -- The client answered (only respond_to_portal_post sets client_decision).
      if coalesce(p ->> 'client_decision', '') in ('approved', 'changes_requested')
        and coalesce(o ->> 'client_decision', '') <> coalesce(p ->> 'client_decision', '')
      then
        select coalesce(nullif(c.payload ->> 'company_name', ''), 'The client') into client_name
        from public.agency_records c where c.entity = 'Client' and c.record_id = p ->> 'client_id';
        client_name := coalesce(client_name, 'The client');
        for person in select * from public.notification_admins() loop
          perform public.notify_person(person,
            case when p ->> 'client_decision' = 'approved' then 'client_approved_post' else 'client_requested_changes' end,
            'SocialPost', new.record_id, '/content-calendar?post=' || new.record_id,
            client_name || case when p ->> 'client_decision' = 'approved' then ' approved a post: ' else ' asked for changes: ' end || title_text,
            case when p ->> 'client_decision' = 'changes_requested' then left(coalesce(p ->> 'client_decision_comment', ''), 300) else '' end,
            actor);
        end loop;
      end if;

      -- Sent to the client for approval: a first time, or again after their comment.
      new_stage := public.social_post_stage(p);
      old_stage := case when is_insert then '' else public.social_post_stage(o) end;
      if new_stage = 'client_approval' and old_stage is distinct from 'client_approval' then
        for person in select * from public.notification_customers(p ->> 'client_id') loop
          if coalesce(o ->> 'client_decision', '') = 'changes_requested' or coalesce(p ->> 'client_previous_comment', '') <> '' then
            perform public.notify_person(person, 'portal_post_updated', 'PortalPost', new.record_id, '/portal/content?post=' || new.record_id,
              'A post was updated after your comment: ' || title_text, 'Please take another look.', actor);
          else
            perform public.notify_person(person, 'portal_post_waiting', 'PortalPost', new.record_id, '/portal/content?post=' || new.record_id,
              'A post is waiting for your approval: ' || title_text, '', actor);
          end if;
        end loop;
      end if;

    -- Client requests and quotes ----------------------------------------------
    elsif new.entity = 'JobRequest' then
      title_text := coalesce(nullif(trim(p ->> 'title'), ''), 'A request');
      select coalesce(nullif(c.payload ->> 'company_name', ''), 'A client') into client_name
      from public.agency_records c where c.entity = 'Client' and c.record_id = p ->> 'client_id';
      client_name := coalesce(client_name, 'A client');

      -- A new request: from 20270117000000 request_intake_after_save() tells admins
      -- once, as "New task from", "New request from" or "over this month's plan".

      -- A quote is sent (no amount in the text).
      if p ->> 'status' = 'quoted' and coalesce(p ->> 'quote_sent_at', '') <> ''
        and (is_insert or coalesce(o ->> 'status', '') <> 'quoted' or coalesce(o ->> 'quote_sent_at', '') <> coalesce(p ->> 'quote_sent_at', ''))
        and coalesce(p ->> 'quote_decision', 'pending') = 'pending'
      then
        for person in select * from public.notification_customers(p ->> 'client_id') loop
          perform public.notify_person(person, 'quote_ready', 'JobRequest', new.record_id, '/portal/jobs/' || new.record_id,
            'Your quote is ready: ' || title_text, 'Open the request to accept or decline it.', actor);
        end loop;
      end if;

      -- The customer accepted or declined it. The reason goes to admins only.
      if coalesce(p ->> 'quote_decision', '') in ('accepted', 'declined')
        and coalesce(o ->> 'quote_decision', 'pending') <> coalesce(p ->> 'quote_decision', '')
      then
        for person in select * from public.notification_admins() loop
          perform public.notify_person(person,
            case when p ->> 'quote_decision' = 'accepted' then 'quote_accepted' else 'quote_declined' end,
            'JobRequest', new.record_id, '/client-requests?request=' || new.record_id,
            client_name || case when p ->> 'quote_decision' = 'accepted' then ' accepted the quote: ' else ' declined the quote: ' end || title_text,
            case when p ->> 'quote_decision' = 'declined' then left(coalesce(p ->> 'quote_decline_reason', ''), 300) else '' end,
            actor);
        end loop;
      end if;

    -- New in 20270117000000: a client commented on a request. Admins, and staff on its task.
    elsif new.entity = 'RequestComment' and is_insert and p ->> 'author_role' = 'customer' then
      select coalesce(nullif(trim(j.payload ->> 'title'), ''), 'a request') into title_text
      from public.agency_records j where j.entity = 'JobRequest' and j.record_id = p ->> 'job_id';
      title_text := coalesce(title_text, 'a request');
      select coalesce(nullif(c.payload ->> 'company_name', ''), 'A client') into client_name
      from public.agency_records c where c.entity = 'Client' and c.record_id = p ->> 'client_id';
      client_name := coalesce(client_name, 'A client');
      for person in select * from public.notification_admins() loop
        perform public.notify_person(person, 'request_comment', 'JobRequest', p ->> 'job_id',
          '/client-requests?request=' || coalesce(p ->> 'job_id', ''),
          client_name || ' commented on ' || title_text, left(coalesce(p ->> 'body', ''), 300), actor);
      end loop;
      for person, title_text in
        select public.notification_uuid(t.payload ->> 'assigned_to'), t.record_id
        from public.agency_records t
        where t.entity = 'Task' and t.payload ->> 'job_request_id' = p ->> 'job_id'
      loop
        if person is not null and not exists (select 1 from public.agency_profiles a where a.id = person and a.role = 'admin') then
          perform public.notify_person(person, 'request_comment', 'Task', title_text, '/tasks?task=' || title_text,
            client_name || ' commented on your task', left(coalesce(p ->> 'body', ''), 300), actor);
        end if;
      end loop;

    -- Work delivered ----------------------------------------------------------
    elsif new.entity = 'JobDelivery' and is_insert then
      title_text := coalesce(nullif(trim(p ->> 'title'), ''), 'New work');
      for person in select * from public.notification_customers(p ->> 'client_id') loop
        perform public.notify_person(person, 'work_delivered', 'JobRequest', p ->> 'job_id', '/portal/jobs/' || coalesce(p ->> 'job_id', ''),
          'Work delivered: ' || title_text, '', actor);
      end loop;

    -- Leads (never the value) ---------------------------------------------------
    elsif new.entity = 'Lead' then
      person := public.notification_uuid(p ->> 'owner_id');
      if person is not null and (is_insert or coalesce(o ->> 'owner_id', '') <> coalesce(p ->> 'owner_id', '')) then
        perform public.notify_person(person, 'lead_assigned', 'Lead', new.record_id, '/leads?lead=' || new.record_id,
          'Lead assigned to you: ' || coalesce(nullif(trim(p ->> 'name'), ''), nullif(trim(p ->> 'company'), ''), 'a lead'), '', actor);
      end if;

    -- Payslips (never the amount) -----------------------------------------------
    elsif new.entity = 'Payslip' then
      person := public.notification_uuid(p ->> 'user_id');
      if person is not null
        and coalesce(p ->> 'status', 'draft') <> 'draft'
        and (is_insert or coalesce(o ->> 'status', 'draft') = 'draft')
      then
        month_label := case when coalesce(p ->> 'month', '') ~ '^\d{4}-\d{2}'
          then to_char(to_date(left(p ->> 'month', 7) || '-01', 'YYYY-MM-DD'), 'FMMonth YYYY') else 'this month' end;
        perform public.notify_person(person, 'payslip_ready', 'Payslip', new.record_id, '/payroll',
          'Your payslip for ' || month_label || ' is ready', '', actor);
      end if;
    end if;
  exception when others then
    -- A notification must never stop the save.
    raise warning 'Notification skipped for % %: %', new.entity, new.record_id, sqlerrm;
  end;
  return null;
end;
$$;

revoke all on function public.agency_records_notify() from public, anon, authenticated;

drop trigger if exists agency_records_notify on public.agency_records;
create trigger agency_records_notify
after insert or update on public.agency_records
for each row
when (new.entity in ('Task', 'SocialPost', 'JobRequest', 'JobDelivery', 'Lead', 'Payslip', 'RequestComment'))
execute function public.agency_records_notify();

-- ---------------------------------------------------------------------------
-- 8. Clients without a portal (most of them)
-- ---------------------------------------------------------------------------
-- Nothing above needs a portal: requests come by link or WhatsApp too, and customer
-- notifications go only to active portal accounts (notification_customers), so a
-- client with none gets none. These let an admin record what a client said on
-- WhatsApp, the phone, by email or in person. Who entered it and when are set here,
-- never by the browser, and it is never shown as if the client pressed a button.

-- "No portal", "Invited" or "Portal active" for every client (our team: admins and
-- staff, so a task never offers "publish to the portal" for a client without one).
create or replace function public.client_portal_statuses()
returns table (client_id text, portal_status text)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not public.is_active_agency_staff() then
    raise exception 'Only our team can see portal access.' using errcode = '42501';
  end if;
  return query
  select c.record_id,
    case
      when exists (select 1 from public.agency_profiles p
        where p.role = 'customer' and p.status = 'active' and p.client_record_id = c.record_id) then 'active'
      when exists (select 1 from public.agency_customer_invitations i
        where i.client_record_id = c.record_id and i.status in ('pending', 'sent') and i.expires_at > now()) then 'invited'
      else 'none'
    end
  from public.agency_records c
  where c.entity = 'Client';
end;
$$;

revoke all on function public.client_portal_statuses() from public, anon;
grant execute on function public.client_portal_statuses() to authenticated;

-- The client answered a quote outside the portal. The note stays with us (on
-- RequestIntake), never on the request the client can read.
create or replace function public.record_quote_answer(target_job_id text, accept_quote boolean, answered_via text, answer_note text default '')
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  job jsonb;
  note text := left(btrim(coalesce(answer_note, '')), 1000);
  entered_name text;
begin
  if not public.is_agency_admin() then
    raise exception 'Only an administrator can record the client''s answer.' using errcode = '42501';
  end if;
  if answered_via not in ('whatsapp', 'phone', 'email', 'in_person') then
    raise exception 'Choose how the client answered.' using errcode = '22023';
  end if;
  select payload into job from public.agency_records where entity = 'JobRequest' and record_id = target_job_id for update;
  if job is null or job ->> 'status' <> 'quoted' or coalesce(job ->> 'quote_decision', 'pending') <> 'pending' then
    raise exception 'This quote is not waiting for an answer.' using errcode = '22023';
  end if;
  select coalesce(nullif(btrim(full_name), ''), email) into entered_name from public.agency_profiles where id = auth.uid();

  update public.agency_records
  set payload = payload || jsonb_build_object(
    'quote_decision', case when accept_quote then 'accepted' else 'declined' end,
    'quote_decided_at', now(),
    'status', case when accept_quote then 'quoted' else 'quote_declined' end,
    'updated_date', now()
  )
  where entity = 'JobRequest' and record_id = target_job_id;

  insert into public.agency_records (entity, record_id, payload)
  values ('RequestIntake', target_job_id, jsonb_build_object(
    'id', target_job_id, 'job_id', target_job_id, 'client_id', job ->> 'client_id', 'mode', 'ask', 'outcome', 'needs_decision',
    'month', to_char(now() at time zone 'Asia/Kolkata', 'YYYY-MM'), 'submitted_at', now(),
    'repeat', false, 'repeat_of', '', 'extra', false, 'task_id', '', 'needs_staff', false, 'not_now_reason', ''
  ))
  on conflict (entity, record_id) do nothing;
  update public.agency_records
  set payload = payload || jsonb_build_object('quote_answer', jsonb_build_object(
    'accepted', accept_quote, 'via', answered_via, 'note', note,
    'entered_by', auth.uid(), 'entered_by_name', coalesce(entered_name, 'An admin'), 'entered_at', now()
  )), updated_at = now()
  where entity = 'RequestIntake' and record_id = target_job_id;
end;
$$;

revoke all on function public.record_quote_answer(text, boolean, text, text) from public, anon;
grant execute on function public.record_quote_answer(text, boolean, text, text) to authenticated;

-- The work was given to the client outside the portal (for example on WhatsApp).
create or replace function public.mark_request_delivered(target_job_id text, delivered_via text, delivery_note text default '')
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  job jsonb;
  entered_name text;
begin
  if not public.is_agency_admin() then
    raise exception 'Only an administrator can mark a request as delivered.' using errcode = '42501';
  end if;
  if delivered_via not in ('whatsapp', 'phone', 'email', 'in_person') then
    raise exception 'Choose how the work was given to the client.' using errcode = '22023';
  end if;
  select payload into job from public.agency_records where entity = 'JobRequest' and record_id = target_job_id for update;
  if job is null or coalesce(job ->> 'status', 'draft') in ('draft', 'not_taken_up') then
    raise exception 'This request cannot be marked as delivered.' using errcode = '22023';
  end if;
  select coalesce(nullif(btrim(full_name), ''), email) into entered_name from public.agency_profiles where id = auth.uid();

  update public.agency_records
  set payload = payload || jsonb_build_object('status', 'delivered', 'delivered_at', now(), 'updated_date', now())
  where entity = 'JobRequest' and record_id = target_job_id;

  insert into public.agency_records (entity, record_id, payload)
  values ('RequestIntake', target_job_id, jsonb_build_object(
    'id', target_job_id, 'job_id', target_job_id, 'client_id', job ->> 'client_id', 'mode', 'ask', 'outcome', 'needs_decision',
    'month', to_char(now() at time zone 'Asia/Kolkata', 'YYYY-MM'), 'submitted_at', now(),
    'repeat', false, 'repeat_of', '', 'extra', false, 'task_id', '', 'needs_staff', false, 'not_now_reason', ''
  ))
  on conflict (entity, record_id) do nothing;
  update public.agency_records
  set payload = payload || jsonb_build_object('delivered_outside', jsonb_build_object(
    'via', delivered_via, 'note', left(btrim(coalesce(delivery_note, '')), 1000),
    'entered_by', auth.uid(), 'entered_by_name', coalesce(entered_name, 'An admin'), 'entered_at', now()
  )), updated_at = now()
  where entity = 'RequestIntake' and record_id = target_job_id;
end;
$$;

revoke all on function public.mark_request_delivered(text, text, text) from public, anon;
grant execute on function public.mark_request_delivered(text, text, text) to authenticated;

-- A post the client approved on WhatsApp: whatsapp_approval on the post, set only by
-- an admin, with who and when filled in here. The client's own decision fields
-- (client_decision ...) are untouched: those stay the client's.
create or replace function public.stamp_whatsapp_post_approval()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  entered_name text;
begin
  if new.entity <> 'SocialPost' then return new; end if;
  if (new.payload -> 'whatsapp_approval') is not distinct from (case when tg_op = 'UPDATE' then old.payload -> 'whatsapp_approval' end) then
    return new;
  end if;
  if auth.uid() is not null and not public.is_agency_admin() then
    raise exception 'Only an administrator can record a WhatsApp approval.' using errcode = '42501';
  end if;
  if jsonb_typeof(new.payload -> 'whatsapp_approval') = 'object' then
    select coalesce(nullif(btrim(full_name), ''), email) into entered_name from public.agency_profiles where id = auth.uid();
    new.payload := jsonb_set(new.payload, '{whatsapp_approval}', jsonb_build_object(
      'note', left(btrim(coalesce(new.payload -> 'whatsapp_approval' ->> 'note', '')), 1000),
      'entered_by', auth.uid(),
      'entered_by_name', coalesce(entered_name, 'An admin'),
      'entered_at', now()
    ));
  end if;
  return new;
end;
$$;

revoke all on function public.stamp_whatsapp_post_approval() from public, anon, authenticated;

drop trigger if exists agency_records_stamp_whatsapp_post_approval on public.agency_records;
create trigger agency_records_stamp_whatsapp_post_approval
before insert or update on public.agency_records
for each row
when (new.entity = 'SocialPost')
execute function public.stamp_whatsapp_post_approval();
