-- Quick request links and pasted WhatsApp requests.
--
--   * client_request_links: one link code per client. 64 random characters; the
--     code never contains the client id. Admins read it; nobody signed in can
--     change it except through the admin functions below.
--       - admin_request_link(client): the client's code, made on first use;
--       - admin_new_request_link(client): a new code; the old one stops working;
--       - admin_set_request_link_enabled(client, on/off).
--   * request_link_sessions: uploads in progress from a link. No role but the
--     server's own key (service_role, used only by the request-link Edge
--     Function) can read or change it.
--   * request_link_info / _start / _file_slot / _finish / _take_stale_sessions:
--     used only by the request-link Edge Function (service_role). They find the
--     client from the code, apply the limits (10 requests an hour and 30 a day
--     per link; 20 started uploads an hour and 40 a day; 10 files a request) and create a
--     submitted JobRequest marked source = 'link'. A wrong, old or turned-off
--     code gets the same answer: not valid. They never return jobs, prices,
--     files or client details: only the agency name, its logo and valid or not.
--   * JobRequest may now hold `source` (link, whatsapp, portal) and `added_by`.
--     prepare_customer_job_request() is restated from 20261115000000 with only
--     those two fields added to its list; customers still cannot set them.
--
-- Safe to run more than once. Requires 20270112000000_leads.sql.

-- ---------------------------------------------------------------------------
-- JobRequest: two more fields
-- ---------------------------------------------------------------------------

create or replace function public.prepare_customer_job_request()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  linked_client_id text;
  client_currency text;
  workspace_currency text;
  quote_response text;
  allowed_fields text[] := array[
    'id', 'created_date', 'updated_date', 'client_id', 'created_by', 'status',
    'title', 'service_id', 'service_type', 'description', 'budget_amount',
    'deadline', 'attachments', 'currency', 'quote_decision',
    'quote_decline_reason', 'quote_decided_at', 'submitted_at',
    'quote_amount', 'quote_notes', 'quote_sent_at', 'project_id',
    'project_created_at', 'last_delivery_id', 'delivered_at',
    -- New in 20270113000000: where the request came from, and who added it.
    'source', 'added_by'
  ];
  unexpected_fields text[];
begin
  if new.entity <> 'JobRequest' then return new; end if;
  if jsonb_typeof(new.payload) <> 'object' then
    raise exception 'Job request payload must be an object.'
      using errcode = '22023';
  end if;

  select array_agg(field_name)
  into unexpected_fields
  from jsonb_object_keys(new.payload) as fields(field_name)
  where not field_name = any(allowed_fields);
  if public.is_active_agency_customer()
    and coalesce(array_length(unexpected_fields, 1), 0) > 0
  then
    raise exception 'Job requests may contain customer-facing request details only.'
      using errcode = '42501';
  end if;

  new.payload := coalesce((
    select jsonb_object_agg(field_name, field_value)
    from jsonb_each(new.payload) as fields(field_name, field_value)
    where field_name = any(allowed_fields)
  ), '{}'::jsonb);

  if tg_op = 'INSERT' and public.is_active_agency_customer() then
    linked_client_id := public.current_portal_client_id();
    if new.payload ->> 'client_id' is distinct from linked_client_id
      or new.payload ->> 'created_by' is distinct from auth.uid()::text
      or coalesce(new.payload ->> 'status', 'draft') <> 'draft'
    then
      raise exception 'Customers may create only their own draft job requests.'
        using errcode = '42501';
    end if;
    if length(trim(coalesce(new.payload ->> 'title', ''))) < 1
      or length(new.payload ->> 'title') > 200
      or length(coalesce(new.payload ->> 'service_type', '')) > 120
      or length(coalesce(new.payload ->> 'description', '')) > 10000
    then
      raise exception 'A job title of up to 200 characters is required; descriptions may be up to 10000 characters.'
        using errcode = '22023';
    end if;
    if coalesce(new.payload ->> 'budget_amount', '') <> ''
      and (
        new.payload ->> 'budget_amount' !~ '^[0-9]+([.][0-9]{1,2})?$'
        or (new.payload ->> 'budget_amount')::numeric < 0
      )
    then
      raise exception 'Budget must be a non-negative amount with up to two decimal places.'
        using errcode = '22023';
    end if;
    if new.payload ? 'attachments' and jsonb_typeof(new.payload -> 'attachments') <> 'array' then
      raise exception 'Job attachments must be a list of private file references.'
        using errcode = '22023';
    end if;
    if jsonb_array_length(coalesce(new.payload -> 'attachments', '[]'::jsonb)) > 0 then
      raise exception 'Save the draft before uploading attachments.'
        using errcode = '22023';
    end if;

    select payload ->> 'currency'
    into client_currency
    from public.agency_records
    where entity = 'Client'
      and record_id = linked_client_id;

    select payload ->> 'default_currency'
    into workspace_currency
    from public.agency_records
    where entity = 'WorkspaceSettings'
    order by created_at
    limit 1;

    if coalesce(new.payload ->> 'service_id', '') <> ''
      and not exists (
        select 1 from public.agency_records
        where entity = 'Service' and record_id = new.payload ->> 'service_id'
      )
    then
      raise exception 'Choose a service offered by the agency.'
        using errcode = '22023';
    end if;

    new.payload := jsonb_build_object(
      'id', new.record_id,
      'created_date', now(),
      'updated_date', now(),
      'client_id', linked_client_id,
      'status', 'draft',
      'title', trim(new.payload ->> 'title'),
      'service_id', coalesce(new.payload ->> 'service_id', ''),
      'service_type', coalesce(new.payload ->> 'service_type', ''),
      'description', coalesce(new.payload ->> 'description', ''),
      'budget_amount', case
        when coalesce(new.payload ->> 'budget_amount', '') = '' then null
        else to_jsonb((new.payload ->> 'budget_amount')::numeric)
      end,
      'deadline', coalesce(new.payload ->> 'deadline', ''),
      'attachments', coalesce(new.payload -> 'attachments', '[]'::jsonb),
      'currency', coalesce(client_currency, workspace_currency, 'INR'),
      'quote_decision', 'pending'
    );
  elsif tg_op = 'UPDATE' and public.is_active_agency_customer() then
    quote_response := current_setting('agency.portal_quote_response', true);
    if quote_response = 'on' and old.payload ->> 'status' = 'quoted' then
      if (new.payload - array['quote_decision', 'quote_decline_reason', 'quote_decided_at', 'status', 'updated_date'])
        is distinct from
        (old.payload - array['quote_decision', 'quote_decline_reason', 'quote_decided_at', 'status', 'updated_date'])
      then
        raise exception 'Quote responses cannot alter the request or quote.'
          using errcode = '42501';
      end if;
      return new;
    end if;

    if old.payload ->> 'status' not in ('draft', 'submitted')
      or new.payload ->> 'status' not in ('draft', 'submitted')
      or (old.payload ->> 'status' = 'submitted' and new.payload ->> 'status' <> 'submitted')
    then
      raise exception 'Customers can edit drafts and submitted requests only.'
        using errcode = '42501';
    end if;

    if (new.payload - array['title', 'service_id', 'service_type', 'description',
                            'budget_amount', 'deadline', 'attachments', 'status',
                            'submitted_at', 'updated_date'])
      is distinct from
      (old.payload - array['title', 'service_id', 'service_type', 'description',
                           'budget_amount', 'deadline', 'attachments', 'status',
                           'submitted_at', 'updated_date'])
    then
      raise exception 'Customers may edit request details only.'
        using errcode = '42501';
    end if;
    if length(trim(coalesce(new.payload ->> 'title', ''))) < 1
      or length(new.payload ->> 'title') > 200
      or length(coalesce(new.payload ->> 'service_type', '')) > 120
      or length(coalesce(new.payload ->> 'description', '')) > 10000
      or (new.payload ? 'attachments' and jsonb_typeof(new.payload -> 'attachments') <> 'array')
    then
      raise exception 'Job request fields or attachments are invalid.'
        using errcode = '22023';
    end if;
    if coalesce(new.payload ->> 'budget_amount', '') <> ''
      and (
        new.payload ->> 'budget_amount' !~ '^[0-9]+([.][0-9]{1,2})?$'
        or (new.payload ->> 'budget_amount')::numeric < 0
      )
    then
      raise exception 'Budget must be a non-negative amount with up to two decimal places.'
        using errcode = '22023';
    end if;
    if coalesce(new.payload ->> 'service_id', '') <> ''
      and not exists (
        select 1 from public.agency_records
        where entity = 'Service' and record_id = new.payload ->> 'service_id'
      )
    then
      raise exception 'Choose a service offered by the agency.'
        using errcode = '22023';
    end if;
    if exists (
      select 1
      from jsonb_array_elements(coalesce(new.payload -> 'attachments', '[]'::jsonb)) as attachment(item)
      where coalesce(item ->> 'key', '') not like new.record_id || '/%'
    ) then
      raise exception 'Attachments must belong to this job.'
        using errcode = '42501';
    end if;

    if old.payload ->> 'status' = 'draft' and new.payload ->> 'status' = 'submitted' then
      new.payload := new.payload || jsonb_build_object('submitted_at', now());
    else
      new.payload := jsonb_set(new.payload, '{submitted_at}', coalesce(old.payload -> 'submitted_at', 'null'::jsonb), true);
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists agency_records_prepare_customer_job_request on public.agency_records;
create trigger agency_records_prepare_customer_job_request
before insert or update of payload on public.agency_records
for each row
when (new.entity = 'JobRequest')
execute function public.prepare_customer_job_request();

-- ---------------------------------------------------------------------------
-- Link codes
-- ---------------------------------------------------------------------------

create table if not exists public.client_request_links (
  client_id text primary key,
  code text not null unique check (code ~ '^[0-9a-f]{64}$'),
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now()
);

alter table public.client_request_links enable row level security;
revoke all on public.client_request_links from public, anon, authenticated;
grant select on public.client_request_links to authenticated;

drop policy if exists client_request_links_admin_read on public.client_request_links;
create policy client_request_links_admin_read
  on public.client_request_links for select to authenticated
  using (public.is_agency_admin());

-- 64 hex characters from two random UUIDs (244 random bits).
create or replace function public.new_request_link_code()
returns text
language sql
volatile
set search_path = public
as $$
  select replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
$$;

revoke all on function public.new_request_link_code() from public, anon, authenticated;

create or replace function public.admin_request_link(target_client_id text)
returns table (code text, enabled boolean)
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_agency_admin() then
    raise exception 'Only an administrator can manage request links.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.agency_records where entity = 'Client' and record_id = target_client_id) then
    raise exception 'That client does not exist.' using errcode = '22023';
  end if;
  insert into public.client_request_links (client_id, code, created_by)
  values (target_client_id, public.new_request_link_code(), auth.uid())
  on conflict (client_id) do nothing;
  return query
    select link.code, link.enabled from public.client_request_links link where link.client_id = target_client_id;
end;
$$;

create or replace function public.admin_new_request_link(target_client_id text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  next_code text := public.new_request_link_code();
begin
  if not public.is_agency_admin() then
    raise exception 'Only an administrator can manage request links.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.agency_records where entity = 'Client' and record_id = target_client_id) then
    raise exception 'That client does not exist.' using errcode = '22023';
  end if;
  insert into public.client_request_links (client_id, code, created_by)
  values (target_client_id, next_code, auth.uid())
  on conflict (client_id) do update
    set code = excluded.code, enabled = true, created_by = auth.uid(), updated_at = now();
  return next_code;
end;
$$;

create or replace function public.admin_set_request_link_enabled(target_client_id text, turn_on boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_agency_admin() then
    raise exception 'Only an administrator can manage request links.' using errcode = '42501';
  end if;
  update public.client_request_links
  set enabled = turn_on, updated_at = now()
  where client_id = target_client_id;
end;
$$;

revoke all on function public.admin_request_link(text) from public, anon;
revoke all on function public.admin_new_request_link(text) from public, anon;
revoke all on function public.admin_set_request_link_enabled(text, boolean) from public, anon;
grant execute on function public.admin_request_link(text) to authenticated;
grant execute on function public.admin_new_request_link(text) to authenticated;
grant execute on function public.admin_set_request_link_enabled(text, boolean) to authenticated;

-- ---------------------------------------------------------------------------
-- Uploads in progress (server only)
-- ---------------------------------------------------------------------------

create table if not exists public.request_link_sessions (
  id uuid primary key default gen_random_uuid(),
  client_id text not null,
  job_id text not null unique,
  file_count integer not null default 0,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '1 day',
  finished_at timestamptz
);

create index if not exists request_link_sessions_client_created
  on public.request_link_sessions (client_id, created_at);

alter table public.request_link_sessions enable row level security;
-- No policies: no signed-in or signed-out role can read or change it.
revoke all on public.request_link_sessions from public, anon, authenticated;

-- The enabled link for a code, or null. Wrong, old and turned-off codes, and
-- links whose client was deleted, look the same.
create or replace function public.request_link_client(link_code text)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select link.client_id
  from public.client_request_links link
  where link.code = link_code
    and link.enabled
    and link_code ~ '^[0-9a-f]{64}$'
    and exists (
      select 1 from public.agency_records client
      where client.entity = 'Client' and client.record_id = link.client_id
    );
$$;

-- What the link page may show: valid or not, and the agency's public name and logo.
create or replace function public.request_link_info(link_code text)
returns table (valid boolean, agency_name text, logo_url text)
language sql
stable
security definer
set search_path = public
as $$
  select
    public.request_link_client(link_code) is not null,
    coalesce(nullif(settings.payload ->> 'workspace_name', ''), 'Agency OS'),
    coalesce(settings.payload ->> 'logo_url', '')
  from (select 1) one
  left join lateral (
    select payload from public.agency_records
    where entity = 'WorkspaceSettings' order by created_at limit 1
  ) settings on true;
$$;

-- Open an upload session. Returns the session and the new request's id, or an
-- error word: 'invalid' (wrong, old or off) or 'limit'.
create or replace function public.request_link_start(link_code text)
returns table (session_id uuid, job_id text, error text)
language plpgsql
security definer
set search_path = public
as $$
declare
  target_client text := public.request_link_client(link_code);
  sent_hour integer;
  sent_day integer;
  started_hour integer;
  started_day integer;
  new_session public.request_link_sessions;
begin
  if target_client is null then
    return query select null::uuid, null::text, 'invalid'::text;
    return;
  end if;
  -- One at a time per client, so the counts cannot be raced.
  perform pg_advisory_xact_lock(hashtextextended('request-link:' || target_client, 0));
  select count(*) filter (where finished_at > now() - interval '1 hour'),
         count(*) filter (where finished_at > now() - interval '1 day'),
         count(*) filter (where created_at > now() - interval '1 hour'),
         count(*) filter (where created_at > now() - interval '1 day')
    into sent_hour, sent_day, started_hour, started_day
  from public.request_link_sessions
  where client_id = target_client and created_at > now() - interval '2 days';
  -- Started uploads count too, sent or not, so a leaked link cannot keep
  -- uploading files it never sends.
  if sent_hour >= 10 or sent_day >= 30 or started_hour >= 20 or started_day >= 40 then
    return query select null::uuid, null::text, 'limit'::text;
    return;
  end if;
  insert into public.request_link_sessions (client_id, job_id)
  values (target_client, gen_random_uuid()::text)
  returning * into new_session;
  return query select new_session.id, new_session.job_id, null::text;
end;
$$;

-- The request id of a usable session for this code, or null.
create or replace function public.request_link_session_job(target_session uuid, link_code text)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select session.job_id
  from public.request_link_sessions session
  where session.id = target_session
    and session.client_id = public.request_link_client(link_code)
    and session.finished_at is null
    and session.expires_at > now();
$$;

-- Take one file slot in a session (at most 10). Returns the request id the
-- file must be stored under, or null when the session is not usable.
create or replace function public.request_link_file_slot(target_session uuid, link_code text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  target_client text := public.request_link_client(link_code);
  slot_job text;
begin
  if target_client is null then return null; end if;
  update public.request_link_sessions
  set file_count = file_count + 1
  where id = target_session
    and client_id = target_client
    and finished_at is null
    and expires_at > now()
    and file_count < 10
  returning job_id into slot_job;
  return slot_job;
end;
$$;

-- Create the submitted request. `files` are { key, name, size, content_type,
-- voice_note }, listed by the Edge Function from what it stored under
-- <job id>/link/ (never taken from the page).
-- Returns null on success, or 'invalid' / 'limit' / 'files'.
create or replace function public.request_link_finish(
  target_session uuid, link_code text, title text, message text, needed_by text, files jsonb
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  target_client text := public.request_link_client(link_code);
  session public.request_link_sessions;
  client_currency text;
  workspace_currency text;
  sent_hour integer;
  sent_day integer;
begin
  if target_client is null then return 'invalid'; end if;
  perform pg_advisory_xact_lock(hashtextextended('request-link:' || target_client, 0));
  select * into session from public.request_link_sessions
  where id = target_session and client_id = target_client and finished_at is null and expires_at > now()
  for update;
  if not found then return 'invalid'; end if;
  select count(*) filter (where finished_at > now() - interval '1 hour'),
         count(*) filter (where finished_at > now() - interval '1 day')
    into sent_hour, sent_day
  from public.request_link_sessions
  where client_id = target_client and created_at > now() - interval '2 days';
  if sent_hour >= 10 or sent_day >= 30 then return 'limit'; end if;
  if jsonb_typeof(coalesce(files, '[]'::jsonb)) <> 'array'
     or jsonb_array_length(coalesce(files, '[]'::jsonb)) > 10
     or exists (
       select 1 from jsonb_array_elements(coalesce(files, '[]'::jsonb)) file
       where coalesce(file ->> 'key', '') not like session.job_id || '/link/%'
     ) then
    return 'files';
  end if;
  if length(btrim(coalesce(title, ''))) < 1 or length(title) > 200
     or length(coalesce(message, '')) > 10000
     or (coalesce(needed_by, '') <> '' and needed_by !~ '^\d{4}-\d{2}-\d{2}$')
     or (btrim(coalesce(message, '')) = '' and jsonb_array_length(coalesce(files, '[]'::jsonb)) = 0) then
    return 'files';
  end if;

  select payload ->> 'currency' into client_currency
  from public.agency_records where entity = 'Client' and record_id = target_client;
  select payload ->> 'default_currency' into workspace_currency
  from public.agency_records where entity = 'WorkspaceSettings' order by created_at limit 1;

  insert into public.agency_records (entity, record_id, payload)
  values ('JobRequest', session.job_id, jsonb_build_object(
    'id', session.job_id,
    'created_date', now(),
    'updated_date', now(),
    'client_id', target_client,
    'created_by', '',
    'status', 'submitted',
    'submitted_at', now(),
    'title', btrim(title),
    'service_id', '',
    'service_type', '',
    'description', coalesce(message, ''),
    'budget_amount', null,
    'deadline', coalesce(needed_by, ''),
    'attachments', coalesce(files, '[]'::jsonb),
    'currency', coalesce(nullif(client_currency, ''), workspace_currency, 'INR'),
    'quote_decision', 'pending',
    'source', 'link'
  ));
  update public.request_link_sessions set finished_at = now() where id = session.id;
  return null;
end;
$$;

-- Unfinished sessions older than a day, at most 20 at a time: removed, and
-- their request ids returned so the Edge Function deletes the files they
-- uploaded. The rest stay for the next start to take, so none is lost.
-- skip locked: two starts at once take different sessions.
create or replace function public.request_link_take_stale_sessions()
returns setof text
language sql
security definer
set search_path = public
as $$
  delete from public.request_link_sessions
  where id in (
    select id from public.request_link_sessions
    where finished_at is null and expires_at < now()
    order by expires_at
    limit 20
    for update skip locked
  )
  returning job_id;
$$;

do $$
declare
  fn text;
begin
  foreach fn in array array[
    'request_link_client(text)', 'request_link_info(text)', 'request_link_start(text)',
    'request_link_session_job(uuid, text)', 'request_link_file_slot(uuid, text)', 'request_link_finish(uuid, text, text, text, text, jsonb)',
    'request_link_take_stale_sessions()'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', fn);
    execute format('grant execute on function public.%s to service_role', fn);
  end loop;
end;
$$;
