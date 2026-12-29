-- One person works on one task at a time: one running timer each, and no overlapping time.
--
-- What this adds:
--   * A check, before anything else, that nobody already has two running timers. If
--     anyone has, the migration stops with their names and tasks and changes nothing.
--   * agency_records_one_running_timer: a unique index, so a person can never have two
--     running timers (a TimeLog with a start time and no end time), even when two
--     devices press Start at the same moment.
--   * enforce_time_log_timer_rules(), a trigger on every new or changed time entry:
--       - saves by the same person wait for each other, so two devices cannot slip past;
--       - staff and customers add and change only their own time: anything else is
--         refused first ("You can only add your own time."), before anything is looked
--         up, so no message tells them about someone else;
--       - only the person can start their own timer (an admin can never start one for
--         someone else); an admin who stops someone else's timer must give a reason;
--       - a timer stopped by a plain save with an end in the future (a phone clock that
--         runs fast) gets the database's time instead, never earlier than the start;
--       - a time that overlaps another entry of the same person, a running timer
--         included, is refused, naming the entry ("Abhijith already has 10:00 to 12:00
--         on Dubai visiting card"). Times are compared to the minute, so an entry may
--         start in the same minute another ends.
--       - never checked: old entries that are not saved again; saves that do not change
--         the person, start or end (a note, billable, the task); stopping a running
--         timer (never refused, so no one loses time); entries with no start time.
--   * start_timer(), stop_timer() and switch_timer(): the database's clock decides the
--     time, so a wrong phone clock cannot make an overlap or lose time. switch_timer()
--     stops one timer and starts the next in one step: both happen or neither does.
--     They run with the person's own access rules (security invoker).
--
-- Unchanged: every access rule (read, insert, update, delete). Old app pages that still
-- create and stop timers with a plain save keep working: those saves pass the same checks.

-- 1. Nobody may have two running timers already. Checked when this runs, not earlier.
do $$
declare
  found text;
begin
  select string_agg(person || ': ' || timers, '; ' order by person) into found
  from (
    select coalesce(nullif(btrim(p.full_name), ''), p.email, t.payload ->> 'user_id') as person,
           string_agg(
             coalesce(nullif(btrim(task.payload ->> 'title'), ''), 'a deleted task')
               || ' (started ' || coalesce(to_char((t.payload ->> 'start_time')::timestamptz at time zone 'Asia/Kolkata', 'DD Mon HH24:MI'), t.payload ->> 'start_time') || ')',
             ', ' order by t.payload ->> 'start_time') as timers
    from public.agency_records t
    left join public.agency_profiles p on p.id::text = t.payload ->> 'user_id'
    left join public.agency_records task on task.entity = 'Task' and task.record_id = t.payload ->> 'task_id'
    where t.entity = 'TimeLog'
      and coalesce(t.payload ->> 'start_time', '') <> ''
      and coalesce(t.payload ->> 'end_time', '') = ''
    group by 1
    having count(*) > 1
  ) people;
  if found is not null then
    raise exception 'Nothing was changed. These people have more than one running timer: %. Stop the extra timers in the app (with the real end time), then run this again.', found;
  end if;
end;
$$;

-- 2. One running timer per person.
create unique index if not exists agency_records_one_running_timer
  on public.agency_records ((payload ->> 'user_id'))
  where entity = 'TimeLog'
    and coalesce(payload ->> 'start_time', '') <> ''
    and coalesce(payload ->> 'end_time', '') = '';

-- A time from a time entry, or null when it is missing or not a time.
create or replace function public.time_log_moment(value text)
returns timestamptz
language plpgsql
stable
set search_path = public
as $$
begin
  if coalesce(btrim(value), '') = '' then return null; end if;
  return value::timestamptz;
exception when others then
  return null;
end;
$$;

revoke all on function public.time_log_moment(text) from public, anon;
grant execute on function public.time_log_moment(text) to authenticated;

-- How a person is named in a message: "You" for the person signed in.
create or replace function public.time_log_person(person_id text)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select case
    when person_id = auth.uid()::text then 'You'
    else coalesce((select coalesce(nullif(btrim(full_name), ''), email) from public.agency_profiles where id::text = person_id), 'This person')
  end;
$$;

revoke all on function public.time_log_person(text) from public, anon, authenticated;

-- The entries of a person that overlap a time, to the minute. An entry with no end is
-- a running timer: it is still going. Entries with no start time, or that fill no whole
-- minute, cannot overlap anything.
create or replace function public.time_log_overlaps(person_id text, from_at timestamptz, to_at timestamptz, except_id text)
returns table (record_id text, task_id text, start_at timestamptz, end_at timestamptz)
language sql
stable
security definer
set search_path = public
as $$
  select r.record_id, r.payload ->> 'task_id', public.time_log_moment(r.payload ->> 'start_time'), public.time_log_moment(r.payload ->> 'end_time')
  from public.agency_records r
  where r.entity = 'TimeLog'
    and r.payload ->> 'user_id' = person_id
    and r.record_id <> coalesce(except_id, '')
    and public.time_log_moment(r.payload ->> 'start_time') is not null
    -- An entry that fills no whole minute (it starts and ends in the same minute) takes
    -- up no time, so it never blocks another one.
    and date_trunc('minute', public.time_log_moment(r.payload ->> 'start_time')) < coalesce(date_trunc('minute', public.time_log_moment(r.payload ->> 'end_time')), 'infinity'::timestamptz)
    and date_trunc('minute', public.time_log_moment(r.payload ->> 'start_time')) < coalesce(date_trunc('minute', to_at), 'infinity'::timestamptz)
    and date_trunc('minute', from_at) < coalesce(date_trunc('minute', public.time_log_moment(r.payload ->> 'end_time')), 'infinity'::timestamptz)
  order by 3;
$$;

revoke all on function public.time_log_overlaps(text, timestamptz, timestamptz, text) from public, anon, authenticated;

-- "Abhijith already has 10:00 to 12:00 on Dubai visiting card" (India time; the day is
-- added when it is not the day of the time being saved).
create or replace function public.time_log_clash_text(person_id text, clash_task text, clash_start timestamptz, clash_end timestamptz, near timestamptz)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select public.time_log_person(person_id)
    || case when person_id = auth.uid()::text then ' already have ' else ' already has ' end
    || case when clash_end is null
         then 'a timer running since ' || to_char(clash_start at time zone 'Asia/Kolkata', 'HH24:MI')
         else to_char(clash_start at time zone 'Asia/Kolkata', 'HH24:MI') || ' to ' || to_char(clash_end at time zone 'Asia/Kolkata', 'HH24:MI')
       end
    || case when (clash_start at time zone 'Asia/Kolkata')::date <> (coalesce(near, clash_start) at time zone 'Asia/Kolkata')::date
         then ' on ' || to_char(clash_start at time zone 'Asia/Kolkata', 'DD Mon') else '' end
    || ' on ' || coalesce((select nullif(btrim(payload ->> 'title'), '') from public.agency_records where entity = 'Task' and record_id = clash_task), 'a deleted task')
    || '.';
$$;

revoke all on function public.time_log_clash_text(text, text, timestamptz, timestamptz, timestamptz) from public, anon, authenticated;

-- 3. The rules on every new or changed time entry.
create or replace function public.enforce_time_log_timer_rules()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  person text := new.payload ->> 'user_id';
  new_start timestamptz := public.time_log_moment(new.payload ->> 'start_time');
  new_end timestamptz := public.time_log_moment(new.payload ->> 'end_time');
  running boolean := coalesce(new.payload ->> 'start_time', '') <> '' and coalesce(new.payload ->> 'end_time', '') = '';
  was_running boolean := false;
  stopping boolean := false;
  times_changed boolean := true;
  clash record;
begin
  if new.entity <> 'TimeLog' then return new; end if;
  if tg_op = 'UPDATE' and old.entity <> 'TimeLog' then return new; end if;
  if coalesce(person, '') = '' then return new; end if;

  -- Only your own time, unless you are an admin: refused first, before the lock and
  -- before anything is looked up, so the message never tells you about anyone else.
  -- On a change, both the person it was for and the person it is now for count.
  if auth.uid() is not null and not public.is_agency_admin() and (
    person <> auth.uid()::text
    or (tg_op = 'UPDATE' and coalesce(old.payload ->> 'user_id', '') <> auth.uid()::text)
  ) then
    raise exception 'You can only add your own time.' using errcode = '42501';
  end if;

  -- Saves by the same person wait for each other (two devices, a double click).
  perform pg_advisory_xact_lock(hashtext('agency-os:time-log:' || person));

  if tg_op = 'UPDATE' then
    was_running := coalesce(old.payload ->> 'start_time', '') <> '' and coalesce(old.payload ->> 'end_time', '') = '';
    stopping := was_running and not running
      and old.payload ->> 'user_id' = person
      and old.payload ->> 'start_time' = new.payload ->> 'start_time';
    times_changed := old.payload ->> 'user_id' is distinct from person
      or old.payload ->> 'start_time' is distinct from new.payload ->> 'start_time'
      or old.payload ->> 'end_time' is distinct from new.payload ->> 'end_time';
    -- A running timer stopped by a plain save (an old page) with an end in the future,
    -- from a phone clock that runs fast: save the database's time instead, never earlier
    -- than the start, and make the minutes match. Otherwise the next Start would be
    -- refused as an overlap until that time passed.
    if stopping and new_end is not null and new_end > now() then
      new_end := greatest(now(), coalesce(new_start, now()));
      new.payload := new.payload || jsonb_build_object(
        'end_time', to_char(new_end at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'duration_minutes', greatest(1, round(extract(epoch from (new_end - coalesce(new_start, new_end))) / 60)::int)
      );
    end if;
  end if;

  -- Signed in (the app). The SQL editor and the database's own jobs are not limited here.
  if auth.uid() is not null then
    -- Only the person starts their own timer; an admin never starts one for someone else.
    if running and person <> auth.uid()::text
       and not (tg_op = 'UPDATE' and was_running and old.payload ->> 'user_id' = person and old.payload ->> 'start_time' = new.payload ->> 'start_time') then
      raise exception 'Only % can start a timer for themselves.', public.time_log_person(person) using errcode = '42501';
    end if;
    -- An admin who stops someone else's timer gives a reason.
    if stopping and person <> auth.uid()::text and coalesce(btrim(new.payload ->> 'stop_reason'), '') = '' then
      raise exception 'Give a reason for stopping someone else''s timer.' using errcode = '22023';
    end if;
  end if;

  -- One running timer per person (the unique index backs this up).
  if running and (tg_op = 'INSERT' or not was_running) then
    select r.record_id as id, r.payload ->> 'task_id' as task_id, public.time_log_moment(r.payload ->> 'start_time') as start_at into clash
    from public.agency_records r
    where r.entity = 'TimeLog' and r.payload ->> 'user_id' = person and r.record_id <> new.record_id
      and coalesce(r.payload ->> 'start_time', '') <> '' and coalesce(r.payload ->> 'end_time', '') = ''
    limit 1;
    if found then
      raise exception '%', public.time_log_clash_text(person, clash.task_id, clash.start_at, null, clash.start_at)
        using errcode = '23505', detail = 'running:' || clash.id, hint = 'timer_running';
    end if;
  end if;

  -- No overlapping time. Never for a stop, a save that leaves the times as they were,
  -- or an entry with no start time.
  if auth.uid() is not null and new_start is not null and not stopping and times_changed then
    if not running and new_end is not null and new_end < new_start then
      raise exception 'The end is before the start.' using errcode = '22023';
    end if;
    select * into clash from public.time_log_overlaps(person, new_start, case when running then null else new_end end, new.record_id) limit 1;
    if found then
      raise exception '%', public.time_log_clash_text(person, clash.task_id, clash.start_at, clash.end_at, new_start)
        using errcode = '23P01', detail = 'overlap:' || clash.record_id, hint = 'time_overlap';
    end if;
  end if;

  return new;
end;
$$;

revoke all on function public.enforce_time_log_timer_rules() from public, anon, authenticated;

drop trigger if exists agency_records_enforce_time_log_timer_rules on public.agency_records;
create trigger agency_records_enforce_time_log_timer_rules
  before insert or update on public.agency_records
  for each row execute function public.enforce_time_log_timer_rules();

-- What the person sees after a stop: entries the stopped time overlaps (it is saved anyway).
create or replace function public.time_log_stop_overlaps(stopped jsonb)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', o.record_id,
    'text', 'This overlaps ' || coalesce((select nullif(btrim(payload ->> 'title'), '') from public.agency_records where entity = 'Task' and record_id = o.task_id), 'a deleted task')
      || ', ' || to_char(o.start_at at time zone 'Asia/Kolkata', 'HH24:MI') || ' to '
      || coalesce(to_char(o.end_at at time zone 'Asia/Kolkata', 'HH24:MI'), 'now') || '. Please check it.'
  ) order by o.start_at), '[]'::jsonb)
  from public.time_log_overlaps(
    stopped ->> 'user_id',
    public.time_log_moment(stopped ->> 'start_time'),
    public.time_log_moment(stopped ->> 'end_time'),
    stopped ->> 'id'
  ) o
  -- Only for the person's own time, or an admin.
  where stopped ->> 'user_id' = auth.uid()::text or public.is_agency_admin();
$$;

revoke all on function public.time_log_stop_overlaps(jsonb) from public, anon;
grant execute on function public.time_log_stop_overlaps(jsonb) to authenticated;

-- A new timer's record. The database sets the person, the start and the day.
create or replace function public.time_log_new_timer(details jsonb, at timestamptz)
returns jsonb
language sql
stable
set search_path = public
as $$
  select jsonb_build_object(
    'id', coalesce(nullif(details ->> 'id', ''), gen_random_uuid()::text),
    'task_id', details ->> 'task_id',
    'is_billable', coalesce((details ->> 'is_billable')::boolean, true),
    'description', coalesce(details ->> 'description', ''),
    'entry_method', 'timer',
    'user_id', auth.uid()::text,
    'start_time', to_char(at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'date', to_char(at at time zone 'Asia/Kolkata', 'YYYY-MM-DD'),
    'created_date', to_char(at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
  );
$$;

-- Reads nothing: it only shapes the record. Used by start_timer() and switch_timer().
revoke all on function public.time_log_new_timer(jsonb, timestamptz) from public, anon;
grant execute on function public.time_log_new_timer(jsonb, timestamptz) to authenticated;

-- 4. Start a timer for yourself, at the database's time.
create or replace function public.start_timer(details jsonb)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  started jsonb;
begin
  if auth.uid() is null then
    raise exception 'Sign in to start a timer.' using errcode = '42501';
  end if;
  if coalesce(details ->> 'task_id', '') = '' then
    raise exception 'Choose a task.' using errcode = '22023';
  end if;
  started := public.time_log_new_timer(details, now());
  insert into public.agency_records (entity, record_id, payload, created_by)
  values ('TimeLog', started ->> 'id', started, auth.uid());
  return started;
end;
$$;

revoke all on function public.start_timer(jsonb) from public, anon;
grant execute on function public.start_timer(jsonb) to authenticated;

-- The stop of a running timer, as a change to its record. real_end: the real stop time
-- the person entered; when it is not given, the database's time, but never before the
-- start (an old page may have started the timer with a phone clock that runs fast).
create or replace function public.time_log_stopped(current jsonb, real_end timestamptz, note text, reason text)
returns jsonb
language plpgsql
stable
set search_path = public
as $$
declare
  started timestamptz := public.time_log_moment(current ->> 'start_time');
  at timestamptz;
  patch jsonb;
begin
  if started is null or coalesce(current ->> 'end_time', '') <> '' then
    raise exception 'This timer was already stopped.' using errcode = '55000', hint = 'timer_not_running';
  end if;
  if real_end is null then
    at := greatest(now(), started);
  else
    -- The same moment is allowed (a quick Switch): it counts as 1 minute, as stops always have.
    if real_end < started then
      raise exception 'The end time must be after the start.' using errcode = '22023';
    end if;
    if real_end > now() + interval '1 minute' then
      raise exception 'The end time cannot be in the future.' using errcode = '22023';
    end if;
    at := real_end;
  end if;
  patch := jsonb_build_object(
    'end_time', to_char(at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'duration_minutes', greatest(1, round(extract(epoch from (at - started)) / 60)::int)
  );
  if coalesce(btrim(note), '') <> '' then patch := patch || jsonb_build_object('timer_note', left(btrim(note), 500)); end if;
  if current ->> 'user_id' <> auth.uid()::text then
    patch := patch || jsonb_build_object('stop_reason', left(btrim(coalesce(reason, '')), 500), 'stopped_by', auth.uid()::text);
  end if;
  return current || patch;
end;
$$;

-- Reads nothing: it only shapes the change. Used by stop_timer() and switch_timer().
revoke all on function public.time_log_stopped(jsonb, timestamptz, text, text) from public, anon;
grant execute on function public.time_log_stopped(jsonb, timestamptz, text, text) to authenticated;

-- 5. Stop a timer. Staff stop only their own (their access rules); an admin may stop
-- someone else's forgotten timer, with a reason. real_end: the real stop time, for a
-- timer left running; otherwise the database's time. The stop is never refused for an
-- overlap: it is saved, and the overlaps are returned so the person can check them.
create or replace function public.stop_timer(log_id text, real_end timestamptz default null, note text default null, reason text default null)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  current jsonb;
  stopped jsonb;
begin
  if auth.uid() is null then
    raise exception 'Sign in to stop a timer.' using errcode = '42501';
  end if;
  select payload into current from public.agency_records where entity = 'TimeLog' and record_id = log_id for update;
  if current is null then
    raise exception 'That timer was not found, or you cannot change it.' using errcode = '42501';
  end if;
  if current ->> 'user_id' <> auth.uid()::text and not public.is_agency_admin() then
    raise exception 'You can only stop your own timer.' using errcode = '42501';
  end if;
  stopped := public.time_log_stopped(current, real_end, note, reason);
  update public.agency_records set payload = stopped where entity = 'TimeLog' and record_id = log_id;
  if not found then
    raise exception 'That timer was not found, or you cannot change it.' using errcode = '42501';
  end if;
  return jsonb_build_object('stopped', stopped, 'overlaps', public.time_log_stop_overlaps(stopped));
end;
$$;

revoke all on function public.stop_timer(text, timestamptz, text, text) from public, anon;
grant execute on function public.stop_timer(text, timestamptz, text, text) to authenticated;

-- 6. Switch: stop your running timer and start the next task, in one step. Both use
-- the database's time: the stop and the start are the same moment, unless the real
-- stop time is given for a timer left running (then the next one starts now).
create or replace function public.switch_timer(stop_log_id text, details jsonb, real_end timestamptz default null, note text default null)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  current jsonb;
  stopped jsonb;
  started jsonb;
begin
  if auth.uid() is null then
    raise exception 'Sign in to switch tasks.' using errcode = '42501';
  end if;
  if coalesce(details ->> 'task_id', '') = '' then
    raise exception 'Choose a task.' using errcode = '22023';
  end if;
  select payload into current from public.agency_records where entity = 'TimeLog' and record_id = stop_log_id for update;
  if current is null or current ->> 'user_id' <> auth.uid()::text then
    raise exception 'You can only switch your own timer.' using errcode = '42501';
  end if;
  stopped := public.time_log_stopped(current, real_end, note, null);
  update public.agency_records set payload = stopped where entity = 'TimeLog' and record_id = stop_log_id;
  -- The next timer never starts before the old one ends.
  started := public.time_log_new_timer(details, greatest(now(), public.time_log_moment(stopped ->> 'end_time')));
  insert into public.agency_records (entity, record_id, payload, created_by)
  values ('TimeLog', started ->> 'id', started, auth.uid());
  return jsonb_build_object('stopped', stopped, 'started', started, 'overlaps', public.time_log_stop_overlaps(stopped));
end;
$$;

revoke all on function public.switch_timer(text, jsonb, timestamptz, text) from public, anon;
grant execute on function public.switch_timer(text, jsonb, timestamptz, text) to authenticated;
