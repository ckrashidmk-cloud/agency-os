-- Leads: Lead, LeadValue and LeadActivity records.
--
--   * Admins: every lead, value and activity.
--   * Staff:
--       - read and change a Lead only when they are its owner (owner_id) or are
--         listed as also working on it (helper_ids);
--       - add a Lead only with themselves as owner, and with nobody else on it;
--       - never change a lead's owner or helpers (admins only);
--       - read and change a LeadValue (the expected value and currency, kept in
--         its own record because a row rule cannot hide one field) only when they
--         own the lead; helpers never see it;
--       - read and add LeadActivity on leads they can see, as themselves; nobody
--         but an admin changes or deletes activity.
--   * Customers read no agency_records at all (is_active_agency_staff), so they
--     see no leads. Signed-out visitors see nothing.
--   * Triggers:
--       - stage must be one of new, contacted, meeting, proposal_sent, won, lost;
--         lost needs a lost_reason;
--       - every stage change (and the lead being added) writes a LeadActivity with
--         who and when, so the history cannot be skipped;
--       - a lead's LeadValue always carries the lead's current owner, also when an
--         admin changes the owner;
--       - a won lead keeps its client link: only an admin changes client_id.
--   * Unchanged: only admins add clients (20261228000000), so a won lead becomes
--     a client when an admin creates it.
--
-- The three policies below restate 20270110000000 with the lead rules added;
-- everything else in them is unchanged. Safe to run more than once.
-- Requires 20270111000000_private_files.sql.

-- ---------------------------------------------------------------------------
-- Helpers. Security definer, so the row rules can look a lead up without
-- reading agency_records through themselves (which would recurse).
-- ---------------------------------------------------------------------------

create or replace function public.is_lead_member(lead_payload jsonb)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select auth.uid() is not null and (
    lead_payload ->> 'owner_id' = auth.uid()::text
    or (
      jsonb_typeof(lead_payload -> 'helper_ids') = 'array'
      and lead_payload -> 'helper_ids' ? auth.uid()::text
    )
  );
$$;

create or replace function public.can_see_lead(target_lead_id text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.is_agency_admin() or exists (
    select 1 from public.agency_records lead
    where lead.entity = 'Lead'
      and lead.record_id = target_lead_id
      and public.is_lead_member(lead.payload)
  );
$$;

revoke all on function public.is_lead_member(jsonb) from public, anon;
revoke all on function public.can_see_lead(text) from public, anon;
grant execute on function public.is_lead_member(jsonb) to authenticated;
grant execute on function public.can_see_lead(text) to authenticated;

-- ---------------------------------------------------------------------------
-- Access rules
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
      -- New: leads they own or help on; values of leads they own; activity of leads they can see.
      or (entity = 'Lead' and public.is_lead_member(payload))
      or (entity = 'LeadValue' and payload ->> 'owner_id' = auth.uid()::text)
      or (entity = 'LeadActivity' and public.can_see_lead(payload ->> 'lead_id'))
      or entity not in (
        'User', 'Task', 'Project', 'Client',
        'Invoice', 'Expense', 'Income', 'Proposal', 'StaffSettings', 'IncentiveTarget',
        'RecurringInvoice', 'ServiceRate',
        -- From 20270110000000.
        'PayrollPerson', 'PayrollRun', 'Payslip', 'SalaryAdvance',
        -- New in this migration.
        'Lead', 'LeadValue', 'LeadActivity'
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
      -- New: staff add leads they own, values of leads they own, and activity on leads they can see.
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
        -- New in this migration.
        'Lead', 'LeadValue', 'LeadActivity'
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
      -- New: staff change leads they own or help on, and values of leads they own. Activity is never changed.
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
        -- New in this migration.
        'Lead', 'LeadValue', 'LeadActivity'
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
      -- New: staff change leads they own or help on, and values of leads they own. Activity is never changed.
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
        -- New in this migration.
        'Lead', 'LeadValue', 'LeadActivity'
      )
    )
  );


-- ---------------------------------------------------------------------------
-- Lead rules
-- ---------------------------------------------------------------------------

create or replace function public.enforce_lead_rules()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  admin boolean := auth.uid() is null or public.is_agency_admin();
  stage text := coalesce(nullif(new.payload ->> 'stage', ''), 'new');
begin
  if stage not in ('new', 'contacted', 'meeting', 'proposal_sent', 'won', 'lost') then
    raise exception 'Unknown lead stage "%".', stage using errcode = '22023';
  end if;
  if stage = 'lost' and nullif(btrim(coalesce(new.payload ->> 'lost_reason', '')), '') is null then
    raise exception 'Give a reason when a lead is lost.' using errcode = '22023';
  end if;
  if not admin then
    if tg_op = 'INSERT' then
      if jsonb_typeof(new.payload -> 'helper_ids') = 'array' and jsonb_array_length(new.payload -> 'helper_ids') > 0 then
        raise exception 'Only an administrator can add other people to a lead.' using errcode = '42501';
      end if;
    else
      if new.payload -> 'owner_id' is distinct from old.payload -> 'owner_id'
         or coalesce(new.payload -> 'helper_ids', '[]'::jsonb) is distinct from coalesce(old.payload -> 'helper_ids', '[]'::jsonb) then
        raise exception 'Only an administrator can change who works on a lead.' using errcode = '42501';
      end if;
      if nullif(old.payload ->> 'client_id', '') is not null
         and new.payload -> 'client_id' is distinct from old.payload -> 'client_id' then
        raise exception 'Only an administrator can change the client a lead became.' using errcode = '42501';
      end if;
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists agency_records_enforce_lead_rules on public.agency_records;
create trigger agency_records_enforce_lead_rules
before insert or update on public.agency_records
for each row
when (new.entity = 'Lead')
execute function public.enforce_lead_rules();

-- Every lead added and every stage change leaves a permanent activity line.
create or replace function public.log_lead_stage()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  from_stage text := case when tg_op = 'UPDATE' then coalesce(nullif(old.payload ->> 'stage', ''), 'new') end;
  to_stage text := coalesce(nullif(new.payload ->> 'stage', ''), 'new');
  activity_id text := gen_random_uuid()::text;
begin
  if tg_op = 'UPDATE' and from_stage = to_stage then
    return new;
  end if;
  insert into public.agency_records (entity, record_id, payload)
  values ('LeadActivity', activity_id, jsonb_build_object(
    'id', activity_id,
    'lead_id', new.record_id,
    'type', case when tg_op = 'INSERT' then 'created' else 'stage' end,
    'from_stage', from_stage,
    'to_stage', to_stage,
    'note', case when to_stage = 'lost' then coalesce(new.payload ->> 'lost_reason', '') else '' end,
    'by', coalesce(auth.uid()::text, ''),
    'at', now(),
    'created_date', now()
  ));
  return new;
end;
$$;

drop trigger if exists agency_records_log_lead_stage on public.agency_records;
create trigger agency_records_log_lead_stage
after insert or update on public.agency_records
for each row
when (new.entity = 'Lead')
execute function public.log_lead_stage();

-- A lead's value always carries the lead's current owner, so only that owner
-- (and admins) can read it.
create or replace function public.enforce_lead_value_owner()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  lead_owner text;
begin
  if new.record_id is distinct from new.payload ->> 'lead_id' then
    raise exception 'A lead value must use its lead''s id.' using errcode = '22023';
  end if;
  select payload ->> 'owner_id' into lead_owner
  from public.agency_records where entity = 'Lead' and record_id = new.record_id;
  if not found then
    raise exception 'That lead does not exist.' using errcode = '22023';
  end if;
  new.payload := new.payload || jsonb_build_object('owner_id', coalesce(lead_owner, ''));
  return new;
end;
$$;

drop trigger if exists agency_records_enforce_lead_value_owner on public.agency_records;
create trigger agency_records_enforce_lead_value_owner
before insert or update on public.agency_records
for each row
when (new.entity = 'LeadValue')
execute function public.enforce_lead_value_owner();

create or replace function public.sync_lead_value_owner()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.payload -> 'owner_id' is distinct from old.payload -> 'owner_id' then
    update public.agency_records
    set payload = payload || jsonb_build_object('owner_id', coalesce(new.payload ->> 'owner_id', '')),
        updated_at = now()
    where entity = 'LeadValue' and record_id = new.record_id;
  end if;
  return new;
end;
$$;

drop trigger if exists agency_records_sync_lead_value_owner on public.agency_records;
create trigger agency_records_sync_lead_value_owner
after update on public.agency_records
for each row
when (new.entity = 'Lead')
execute function public.sync_lead_value_owner();

-- Activity: one of the known types. Stage history ('created', 'stage') is only
-- ever written by log_lead_stage(). This function runs with the caller's own
-- rights (security invoker): a signed-in user's statement runs as the
-- `authenticated` role, while log_lead_stage() runs as its owner.
create or replace function public.enforce_lead_activity_rules()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
begin
  if coalesce(new.payload ->> 'type', '') not in ('created', 'stage', 'call', 'meeting', 'note', 'whatsapp', 'email') then
    raise exception 'Unknown lead activity type.' using errcode = '22023';
  end if;
  if new.payload ->> 'type' in ('created', 'stage') and current_user in ('authenticated', 'anon') then
    raise exception 'Stage history is written by the database.' using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists agency_records_enforce_lead_activity_rules on public.agency_records;
create trigger agency_records_enforce_lead_activity_rules
before insert or update on public.agency_records
for each row
when (new.entity = 'LeadActivity')
execute function public.enforce_lead_activity_rules();
