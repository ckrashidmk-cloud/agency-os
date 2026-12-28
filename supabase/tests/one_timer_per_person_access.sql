-- Optional manual check of one timer per person (20270118000000_one_timer_per_person.sql).
-- Run it in the Supabase SQL editor AFTER that migration. Everything happens in one
-- transaction that is rolled back at the end, so nothing is kept.
--
-- 1. Put real ids below: an admin, two staff members and a customer (all active), and
--    two task record ids. The staff members must have no running timer right now.
-- 2. Run it. Each line says PASS or FAIL.

begin;

do $$
declare
  admin_id  uuid := '00000000-0000-0000-0000-000000000000'; -- an admin
  staff1_id uuid := '00000000-0000-0000-0000-000000000000'; -- staff member 1
  staff2_id uuid := '00000000-0000-0000-0000-000000000000'; -- staff member 2
  cust_id   uuid := '00000000-0000-0000-0000-000000000000'; -- a customer
  task_a    text := 'task-a-record-id';
  task_b    text := 'task-b-record-id';
  as_admin  text := json_build_object('sub', admin_id, 'role', 'authenticated', 'app_metadata', json_build_object('provider', 'email'))::text;
  as_staff1 text := json_build_object('sub', staff1_id, 'role', 'authenticated', 'app_metadata', json_build_object('provider', 'email'))::text;
  as_staff2 text := json_build_object('sub', staff2_id, 'role', 'authenticated', 'app_metadata', json_build_object('provider', 'email'))::text;
  as_cust   text := json_build_object('sub', cust_id, 'role', 'authenticated', 'app_metadata', json_build_object('provider', 'email'))::text;
  a jsonb;
  b jsonb;
  failed boolean;
  message text;
  t0 timestamptz := date_trunc('minute', now()) - interval '3 days';
begin
  -- Run as signed-in people (their access rules apply).
  execute 'set local role authenticated';

  -- 1. Start, and a second Start (another device or a double click) is refused.
  perform set_config('request.jwt.claims', as_staff1, true);
  a := public.start_timer(jsonb_build_object('task_id', task_a));
  raise notice '% start_timer: the database sets the person and the start', case when a ->> 'user_id' = staff1_id::text and a ->> 'entry_method' = 'timer' then 'PASS' else 'FAIL' end;
  begin
    perform public.start_timer(jsonb_build_object('task_id', task_b));
    failed := false;
  exception when others then
    failed := sqlstate = '23505';
    message := sqlerrm;
  end;
  raise notice '% a second running timer is refused: %', case when failed then 'PASS' else 'FAIL' end, message;

  -- 1b. Someone else's time: refused first, and the message names no one.
  perform set_config('request.jwt.claims', as_cust, true);
  begin
    insert into public.agency_records (entity, record_id, payload, created_by)
    values ('TimeLog', 'check-cust', jsonb_build_object('id', 'check-cust', 'user_id', staff1_id::text, 'task_id', task_a, 'start_time', now()), cust_id);
    failed := false;
  exception when others then failed := sqlstate = '42501' and sqlerrm = 'You can only add your own time.'; message := sqlerrm; end;
  raise notice '% a customer adding time for staff is refused, naming no one: %', case when failed then 'PASS' else 'FAIL' end, message;
  perform set_config('request.jwt.claims', as_staff2, true);
  begin
    insert into public.agency_records (entity, record_id, payload, created_by)
    values ('TimeLog', 'check-staff2', jsonb_build_object('id', 'check-staff2', 'user_id', staff1_id::text, 'task_id', task_a, 'start_time', now() - interval '3 days', 'end_time', now() - interval '3 days' + interval '1 hour', 'duration_minutes', 60), staff2_id);
    failed := false;
  exception when others then failed := sqlstate = '42501' and sqlerrm = 'You can only add your own time.'; message := sqlerrm; end;
  raise notice '% another staff member adding time for them is refused, naming no one: %', case when failed then 'PASS' else 'FAIL' end, message;
  perform set_config('request.jwt.claims', as_staff1, true);

  -- 2. Switch: stopped and started at the same moment; only one runs.
  b := public.switch_timer(a ->> 'id', jsonb_build_object('task_id', task_b));
  raise notice '% Switch: the stop and the start are the same moment', case when b -> 'stopped' ->> 'end_time' = b -> 'started' ->> 'start_time' then 'PASS' else 'FAIL' end;
  raise notice '% Switch: only one timer is running', case when (
    select count(*) from public.agency_records where entity = 'TimeLog' and payload ->> 'user_id' = staff1_id::text
      and coalesce(payload ->> 'start_time', '') <> '' and coalesce(payload ->> 'end_time', '') = '') = 1 then 'PASS' else 'FAIL' end;

  -- 3. Other people.
  perform set_config('request.jwt.claims', as_staff2, true);
  begin perform public.stop_timer(b -> 'started' ->> 'id'); failed := false; exception when others then failed := true; end;
  raise notice '% staff cannot stop someone else''s timer', case when failed then 'PASS' else 'FAIL' end;
  perform set_config('request.jwt.claims', as_cust, true);
  begin perform public.stop_timer(b -> 'started' ->> 'id'); failed := false; exception when others then failed := true; end;
  raise notice '% customers cannot stop a timer', case when failed then 'PASS' else 'FAIL' end;
  perform set_config('request.jwt.claims', as_admin, true);
  begin
    insert into public.agency_records (entity, record_id, payload, created_by)
    values ('TimeLog', 'check-for-staff2', jsonb_build_object('id', 'check-for-staff2', 'user_id', staff2_id::text, 'task_id', task_a, 'start_time', now()), admin_id);
    failed := false;
  exception when others then failed := sqlstate = '42501'; end;
  raise notice '% an admin can never start a timer for a staff member', case when failed then 'PASS' else 'FAIL' end;
  begin perform public.stop_timer(b -> 'started' ->> 'id'); failed := false; exception when others then failed := sqlstate = '22023'; end;
  raise notice '% an admin stopping a staff member''s timer must give a reason', case when failed then 'PASS' else 'FAIL' end;
  a := public.stop_timer(b -> 'started' ->> 'id', null, null, 'Check: left running');
  raise notice '% with a reason, the admin stops it and the reason is kept', case when a -> 'stopped' ->> 'stop_reason' = 'Check: left running' then 'PASS' else 'FAIL' end;

  -- 4. Overlapping time (3 days ago, in whole minutes).
  perform set_config('request.jwt.claims', as_staff1, true);
  insert into public.agency_records (entity, record_id, payload, created_by)
  values ('TimeLog', 'check-m1', jsonb_build_object('id', 'check-m1', 'user_id', staff1_id::text, 'task_id', task_a, 'start_time', t0, 'end_time', t0 + interval '2 hours', 'duration_minutes', 120), staff1_id);
  begin
    insert into public.agency_records (entity, record_id, payload, created_by)
    values ('TimeLog', 'check-m2', jsonb_build_object('id', 'check-m2', 'user_id', staff1_id::text, 'task_id', task_b, 'start_time', t0 + interval '1 hour', 'end_time', t0 + interval '3 hours', 'duration_minutes', 120), staff1_id);
    failed := false;
  exception when others then failed := sqlstate = '23P01'; message := sqlerrm; end;
  raise notice '% an overlapping entry is refused: %', case when failed then 'PASS' else 'FAIL' end, message;
  begin
    insert into public.agency_records (entity, record_id, payload, created_by)
    values ('TimeLog', 'check-m3', jsonb_build_object('id', 'check-m3', 'user_id', staff1_id::text, 'task_id', task_b, 'start_time', t0 + interval '2 hours', 'end_time', t0 + interval '3 hours', 'duration_minutes', 60), staff1_id);
    failed := false;
  exception when others then failed := true; message := sqlerrm; end;
  raise notice '% an entry may start in the same minute another ends', case when not failed then 'PASS' else 'FAIL' end;
  begin
    update public.agency_records set payload = payload || '{"description":"only the note"}' where entity = 'TimeLog' and record_id = 'check-m1';
    failed := false;
  exception when others then failed := true; end;
  raise notice '% editing only the note works', case when not failed then 'PASS' else 'FAIL' end;
end;
$$;

rollback;
