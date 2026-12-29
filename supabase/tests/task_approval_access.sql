-- Optional manual check of task approval (20270119000000_task_approval.sql).
-- Run it in the Supabase SQL editor AFTER that migration. Everything happens in one
-- transaction that is rolled back at the end, so nothing is kept.
--
-- 1. Put real ids below (all active, signing in with email):
--      an admin;
--      a staff member (the assignee) whose Reporting manager is the manager below;
--      that manager;
--      another staff member as the reviewer: NOT in the assignee's team (not their
--      manager, and the assignee is not theirs);
--      an unrelated staff member;
--      a customer.
-- 2. Run it. Each line says PASS or FAIL.

begin;

do $$
declare
  admin_id    uuid := '00000000-0000-0000-0000-000000000000'; -- an admin
  assignee_id uuid := '00000000-0000-0000-0000-000000000000'; -- staff: does the work
  manager_id  uuid := '00000000-0000-0000-0000-000000000000'; -- the assignee's reporting manager
  reviewer_id uuid := '00000000-0000-0000-0000-000000000000'; -- staff: reviewer, outside the assignee's team
  other_id    uuid := '00000000-0000-0000-0000-000000000000'; -- unrelated staff
  cust_id     uuid := '00000000-0000-0000-0000-000000000000'; -- a customer
  failed boolean;
  message text;
  n integer;
  before_count integer;
  p jsonb;
begin
  -- ------------------------------------------------------------------------
  -- Test tasks, saved as a server job (no one signed in).
  -- ------------------------------------------------------------------------
  perform set_config('request.jwt.claims', '', true);
  insert into public.agency_records (entity, record_id, payload) values
    ('Task', 'check-approval-1', jsonb_build_object('id', 'check-approval-1', 'title', 'Approval check', 'description', 'Original', 'deadline', '2030-01-31',
      'status', 'in_progress', 'assigned_to', assignee_id::text, 'reviewer_id', reviewer_id::text)),
    ('Task', 'check-approval-2', jsonb_build_object('id', 'check-approval-2', 'title', 'Admin own', 'status', 'todo', 'assigned_to', admin_id::text)),
    ('Task', 'check-approval-4', jsonb_build_object('id', 'check-approval-4', 'title', 'Reviewer has time', 'status', 'review', 'assigned_to', assignee_id::text, 'reviewer_id', reviewer_id::text));
  -- The reviewer logged time on task 4.
  insert into public.agency_records (entity, record_id, payload) values
    ('TimeLog', 'check-approval-time', jsonb_build_object('id', 'check-approval-time', 'task_id', 'check-approval-4', 'user_id', reviewer_id::text,
      'start_time', '2026-12-01T09:00:00Z', 'end_time', '2026-12-01T10:00:00Z', 'duration_minutes', 60));
  -- An old task with a status from before this rule, saved with triggers off.
  set local session_replication_role = replica;
  insert into public.agency_records (entity, record_id, payload) values
    ('Task', 'check-approval-5', jsonb_build_object('id', 'check-approval-5', 'title', 'Old task', 'status', 'completed', 'assigned_to', assignee_id::text));
  set local session_replication_role = origin;

  execute 'set local role authenticated';

  -- ------------------------------------------------------------------------
  -- The assignee.
  -- ------------------------------------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', assignee_id, 'role', 'authenticated', 'app_metadata', json_build_object('provider', 'email'))::text, true);

  begin
    insert into public.agency_records (entity, record_id, payload, created_by)
    values ('Task', 'check-approval-new', jsonb_build_object('id', 'check-approval-new', 'title', 'New', 'status', 'done', 'assigned_to', assignee_id::text), assignee_id);
    failed := false;
  exception when others then failed := sqlstate = '42501'; message := sqlerrm; end;
  raise notice '% staff cannot create a task as Done: %', case when failed then 'PASS' else 'FAIL' end, message;

  begin
    insert into public.agency_records (entity, record_id, payload, created_by)
    values ('Task', 'check-approval-new', jsonb_build_object('id', 'check-approval-new', 'title', 'New', 'status', 'Done', 'assigned_to', assignee_id::text), assignee_id);
    failed := false;
  exception when others then failed := sqlstate = '22023'; message := sqlerrm; end;
  raise notice '% [3] a new task with status "Done" is refused: %', case when failed then 'PASS' else 'FAIL' end, message;

  begin
    insert into public.agency_records (entity, record_id, payload, created_by)
    values ('Task', 'check-approval-new', jsonb_build_object('id', 'check-approval-new', 'title', 'New', 'status', 'completed', 'assigned_to', assignee_id::text), assignee_id);
    failed := false;
  exception when others then failed := sqlstate = '22023'; message := sqlerrm; end;
  raise notice '% [3] a new task with status "completed" is refused: %', case when failed then 'PASS' else 'FAIL' end, message;

  update public.agency_records set payload = payload || '{"title":"Approval check, renamed"}' where entity = 'Task' and record_id = 'check-approval-1';
  get diagnostics n = row_count;
  raise notice '% [1] the assignee saves their task when its reviewer (outside their team) is set and not changed', case when n = 1 then 'PASS' else 'FAIL' end;

  begin
    update public.agency_records set payload = payload || jsonb_build_object('reviewer_id', other_id::text) where entity = 'Task' and record_id = 'check-approval-1';
    get diagnostics n = row_count;
    failed := n = 0;
  exception when others then failed := sqlstate = '42501'; message := sqlerrm; end;
  raise notice '% [1] the assignee still cannot make someone outside their team the reviewer: %', case when failed then 'PASS' else 'FAIL' end, message;

  begin
    update public.agency_records set payload = payload || '{"status":"done"}' where entity = 'Task' and record_id = 'check-approval-1';
    failed := false;
  exception when others then failed := sqlstate = '42501'; message := sqlerrm; end;
  raise notice '% the assignee cannot skip to Done: %', case when failed then 'PASS' else 'FAIL' end, message;

  foreach message in array array['Done', 'completed', 'finished', ''] loop
    begin
      update public.agency_records set payload = payload || jsonb_build_object('status', message) where entity = 'Task' and record_id = 'check-approval-1';
      failed := false;
    exception when others then failed := sqlstate = '22023'; end;
    raise notice '% [3] changing the status to "%" is refused', case when failed then 'PASS' else 'FAIL' end, message;
  end loop;

  update public.agency_records set payload = payload || '{"status":"review"}' where entity = 'Task' and record_id = 'check-approval-1';
  get diagnostics n = row_count;
  raise notice '% the assignee moves the task to Review', case when n = 1 then 'PASS' else 'FAIL' end;

  begin
    update public.agency_records set payload = payload || '{"status":"done"}' where entity = 'Task' and record_id = 'check-approval-1';
    failed := false;
  exception when others then failed := sqlstate = '42501'; message := sqlerrm; end;
  raise notice '% the assignee cannot approve their own task: %', case when failed then 'PASS' else 'FAIL' end, message;

  begin
    update public.agency_records set payload = payload || jsonb_build_object('reviewer_id', assignee_id::text) where entity = 'Task' and record_id = 'check-approval-1';
    get diagnostics n = row_count;
    failed := n = 0;
  exception when others then failed := sqlstate = '42501'; message := sqlerrm; end;
  raise notice '% the assignee cannot swap the reviewer while in Review: %', case when failed then 'PASS' else 'FAIL' end, message;

  begin
    update public.agency_records set payload = payload || '{"review_note":"I approve myself"}' where entity = 'Task' and record_id = 'check-approval-1';
    failed := false;
  exception when others then failed := sqlstate = '42501'; message := sqlerrm; end;
  raise notice '% [4] the assignee cannot write a send-back reason: %', case when failed then 'PASS' else 'FAIL' end, message;

  update public.agency_records set payload = payload || '{"title":"Old task, renamed"}' where entity = 'Task' and record_id = 'check-approval-5';
  select payload into p from public.agency_records where entity = 'Task' and record_id = 'check-approval-5';
  raise notice '% [3] an old task with an old status ("completed") can still be edited, and keeps it', case when p ->> 'title' = 'Old task, renamed' and p ->> 'status' = 'completed' then 'PASS' else 'FAIL' end;

  -- ------------------------------------------------------------------------
  -- Unrelated staff.
  -- ------------------------------------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', other_id, 'role', 'authenticated', 'app_metadata', json_build_object('provider', 'email'))::text, true);
  begin
    update public.agency_records set payload = payload || '{"status":"done"}' where entity = 'Task' and record_id = 'check-approval-1';
    get diagnostics n = row_count;
    failed := n = 0;
  exception when others then failed := sqlstate = '42501'; end;
  raise notice '% unrelated staff cannot approve (0 rows changed)', case when failed then 'PASS' else 'FAIL' end;
  select count(*) into n from public.task_stage_events where task_id = 'check-approval-1';
  raise notice '% unrelated staff cannot read its history', case when n = 0 then 'PASS' else 'FAIL' end;

  -- ------------------------------------------------------------------------
  -- The reviewer: only the stage, nothing else.
  -- ------------------------------------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', reviewer_id, 'role', 'authenticated', 'app_metadata', json_build_object('provider', 'email'))::text, true);

  foreach message in array array['title', 'description', 'deadline', 'client_id', 'assigned_to', 'reviewer_id'] loop
    begin
      update public.agency_records set payload = payload || jsonb_build_object('status', 'done', message, case when message in ('assigned_to', 'reviewer_id') then other_id::text else 'changed' end)
      where entity = 'Task' and record_id = 'check-approval-1';
      get diagnostics n = row_count;
      failed := n = 0;
    exception when others then failed := sqlstate = '42501'; end;
    raise notice '% [1] the reviewer cannot change % (even while approving)', case when failed then 'PASS' else 'FAIL' end, message;
  end loop;
  begin
    update public.agency_records set payload = payload || '{"description":"changed"}' where entity = 'Task' and record_id = 'check-approval-1';
    get diagnostics n = row_count;
    failed := n = 0;
  exception when others then failed := sqlstate = '42501'; end;
  raise notice '% [1] the reviewer cannot change the description on its own', case when failed then 'PASS' else 'FAIL' end;

  begin
    update public.agency_records set payload = payload || '{"status":"in_progress"}' where entity = 'Task' and record_id = 'check-approval-1';
    failed := false;
  exception when others then failed := sqlstate = '23514'; message := sqlerrm; end;
  raise notice '% sending back without a reason is refused: %', case when failed then 'PASS' else 'FAIL' end, message;

  update public.agency_records set payload = payload || '{"status":"in_progress","stage_note":"Check: logo too small"}' where entity = 'Task' and record_id = 'check-approval-1'
  returning payload into p;
  raise notice '% [1] the reviewer sends it back, and the reason is kept for the assignee', case when p ->> 'review_note' = 'Check: logo too small' and p ->> 'review_note_by' = reviewer_id::text and not p ? 'stage_note' then 'PASS' else 'FAIL' end;

  -- ------------------------------------------------------------------------
  -- The assignee cannot change or clear the reason.
  -- ------------------------------------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', assignee_id, 'role', 'authenticated', 'app_metadata', json_build_object('provider', 'email'))::text, true);
  begin
    update public.agency_records set payload = payload || '{"review_note":"Looks fine to me"}' where entity = 'Task' and record_id = 'check-approval-1';
    failed := false;
  exception when others then failed := sqlstate = '42501'; end;
  raise notice '% [4] the assignee cannot edit the reason', case when failed then 'PASS' else 'FAIL' end;
  begin
    update public.agency_records set payload = payload - 'review_note' - 'review_note_by' - 'review_note_at' where entity = 'Task' and record_id = 'check-approval-1';
    failed := false;
  exception when others then failed := sqlstate = '42501'; end;
  raise notice '% [4] the assignee cannot clear the reason', case when failed then 'PASS' else 'FAIL' end;
  begin
    update public.agency_records set payload = payload || jsonb_build_object('review_note_by', assignee_id::text) where entity = 'Task' and record_id = 'check-approval-1';
    failed := false;
  exception when others then failed := sqlstate = '42501'; end;
  raise notice '% [4] the assignee cannot change who gave the reason', case when failed then 'PASS' else 'FAIL' end;

  update public.agency_records set payload = payload || '{"status":"review"}' where entity = 'Task' and record_id = 'check-approval-1';

  -- ------------------------------------------------------------------------
  -- The reviewer approves and reopens; the manager approves.
  -- ------------------------------------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', reviewer_id, 'role', 'authenticated', 'app_metadata', json_build_object('provider', 'email'))::text, true);
  update public.agency_records set payload = payload || '{"status":"done","activity_json":"[]","updated_date":"2026-12-29T10:00:00Z","completed_at":"2026-12-29T10:00:00Z"}'
  where entity = 'Task' and record_id = 'check-approval-1'
  returning payload into p;
  raise notice '% [1] the reviewer approves it to Done (with the fields the app sends)', case when p ->> 'status' = 'done' and not p ? 'review_note' then 'PASS' else 'FAIL' end;

  perform set_config('request.jwt.claims', json_build_object('sub', assignee_id, 'role', 'authenticated', 'app_metadata', json_build_object('provider', 'email'))::text, true);
  begin
    update public.agency_records set payload = payload || '{"status":"in_progress"}' where entity = 'Task' and record_id = 'check-approval-1';
    failed := false;
  exception when others then failed := sqlstate = '42501'; end;
  raise notice '% the assignee cannot reopen a Done task', case when failed then 'PASS' else 'FAIL' end;

  perform set_config('request.jwt.claims', json_build_object('sub', reviewer_id, 'role', 'authenticated', 'app_metadata', json_build_object('provider', 'email'))::text, true);
  update public.agency_records set payload = payload || '{"status":"in_progress"}' where entity = 'Task' and record_id = 'check-approval-1';
  get diagnostics n = row_count;
  raise notice '% [1] the reviewer can reopen it', case when n = 1 then 'PASS' else 'FAIL' end;

  perform set_config('request.jwt.claims', json_build_object('sub', assignee_id, 'role', 'authenticated', 'app_metadata', json_build_object('provider', 'email'))::text, true);
  update public.agency_records set payload = payload || '{"status":"review"}' where entity = 'Task' and record_id = 'check-approval-1';
  perform set_config('request.jwt.claims', json_build_object('sub', manager_id, 'role', 'authenticated', 'app_metadata', json_build_object('provider', 'email'))::text, true);
  update public.agency_records set payload = payload || '{"status":"done"}' where entity = 'Task' and record_id = 'check-approval-1';
  get diagnostics n = row_count;
  raise notice '% the assignee''s manager can approve it', case when n = 1 then 'PASS' else 'FAIL' end;

  -- ------------------------------------------------------------------------
  -- [2] Self-approval: a manager hands their own task to a junior.
  -- ------------------------------------------------------------------------
  insert into public.agency_records (entity, record_id, payload, created_by)
  values ('Task', 'check-approval-3', jsonb_build_object('id', 'check-approval-3', 'title', 'Manager own', 'status', 'in_progress', 'assigned_to', manager_id::text), manager_id);
  update public.agency_records set payload = payload || jsonb_build_object('assigned_to', assignee_id::text) where entity = 'Task' and record_id = 'check-approval-3';
  update public.agency_records set payload = payload || '{"status":"review"}' where entity = 'Task' and record_id = 'check-approval-3';
  begin
    update public.agency_records set payload = payload || '{"status":"done"}' where entity = 'Task' and record_id = 'check-approval-3';
    failed := false;
  exception when others then failed := sqlstate = '42501'; message := sqlerrm; end;
  raise notice '% [2] a manager cannot approve a task that was theirs, after handing it to a junior: %', case when failed then 'PASS' else 'FAIL' end, message;

  perform set_config('request.jwt.claims', json_build_object('sub', assignee_id, 'role', 'authenticated', 'app_metadata', json_build_object('provider', 'email'))::text, true);
  update public.agency_records set payload = payload || '{"status":"in_progress"}' where entity = 'Task' and record_id = 'check-approval-3';
  perform set_config('request.jwt.claims', json_build_object('sub', manager_id, 'role', 'authenticated', 'app_metadata', json_build_object('provider', 'email'))::text, true);
  update public.agency_records set payload = payload || jsonb_build_object('assigned_to', assignee_id::text, 'title', 'Manager own (edited)') where entity = 'Task' and record_id = 'check-approval-3';
  perform set_config('request.jwt.claims', json_build_object('sub', assignee_id, 'role', 'authenticated', 'app_metadata', json_build_object('provider', 'email'))::text, true);
  update public.agency_records set payload = payload || '{"status":"review"}' where entity = 'Task' and record_id = 'check-approval-3';
  perform set_config('request.jwt.claims', json_build_object('sub', manager_id, 'role', 'authenticated', 'app_metadata', json_build_object('provider', 'email'))::text, true);
  begin
    update public.agency_records set payload = payload || '{"status":"done"}' where entity = 'Task' and record_id = 'check-approval-3';
    failed := false;
  exception when others then failed := sqlstate = '42501'; end;
  raise notice '% [2] ...nor later, after the junior sent it to Review (they were once its assignee and sent it to Review)', case when failed then 'PASS' else 'FAIL' end;

  perform set_config('request.jwt.claims', json_build_object('sub', reviewer_id, 'role', 'authenticated', 'app_metadata', json_build_object('provider', 'email'))::text, true);
  begin
    update public.agency_records set payload = payload || '{"status":"done"}' where entity = 'Task' and record_id = 'check-approval-4';
    failed := false;
  exception when others then failed := sqlstate = '42501'; message := sqlerrm; end;
  raise notice '% [2] a reviewer with time entries on the task cannot approve it: %', case when failed then 'PASS' else 'FAIL' end, message;

  perform set_config('request.jwt.claims', json_build_object('sub', admin_id, 'role', 'authenticated', 'app_metadata', json_build_object('provider', 'email'))::text, true);
  update public.agency_records set payload = payload || '{"status":"done"}' where entity = 'Task' and record_id = 'check-approval-3';
  get diagnostics n = row_count;
  raise notice '% [2] an admin approves it instead', case when n = 1 then 'PASS' else 'FAIL' end;

  -- ------------------------------------------------------------------------
  -- Admin.
  -- ------------------------------------------------------------------------
  update public.agency_records set payload = payload || '{"status":"done"}' where entity = 'Task' and record_id = 'check-approval-2';
  select count(*) into n from public.task_stage_events
  where task_id = 'check-approval-2' and to_status = 'done' and self_finished and note = 'Finished by admin, no separate review';
  raise notice '% an admin finishing their own task is recorded as no separate review', case when n = 1 then 'PASS' else 'FAIL' end;
  begin
    update public.agency_records set payload = payload || '{"status":"Done"}' where entity = 'Task' and record_id = 'check-approval-4';
    failed := false;
  exception when others then failed := sqlstate = '22023'; end;
  raise notice '% [3] an admin cannot set the status "Done" either', case when failed then 'PASS' else 'FAIL' end;
  begin
    update public.agency_records set payload = payload || '{"review_note":"Set by hand"}' where entity = 'Task' and record_id = 'check-approval-4';
    failed := false;
  exception when others then failed := sqlstate = '42501'; end;
  raise notice '% [4] an admin cannot write the reason by hand either', case when failed then 'PASS' else 'FAIL' end;

  -- ------------------------------------------------------------------------
  -- History.
  -- ------------------------------------------------------------------------
  select count(*) into n from public.task_stage_events where task_id = 'check-approval-1';
  raise notice '% every stage change of task 1 was recorded, and no refused one (% rows, expected 8)', case when n = 8 then 'PASS' else 'FAIL' end, n;
  select count(*) into n from public.task_stage_events
  where task_id = 'check-approval-1' and actor_id = reviewer_id and actor_role = 'reviewer' and from_status = 'review' and to_status = 'in_progress' and note = 'Check: logo too small';
  raise notice '% the send-back names the reviewer, their role, both stages and the reason', case when n = 1 then 'PASS' else 'FAIL' end;

  select count(*) into before_count from public.task_stage_events where task_id = 'check-approval-1';
  insert into public.agency_records (entity, record_id, payload, created_by)
  values ('Task', 'check-approval-1', jsonb_build_object('id', 'check-approval-1', 'title', 'Duplicate', 'status', 'todo'), admin_id)
  on conflict (entity, record_id) do nothing;
  select count(*) into n from public.task_stage_events where task_id = 'check-approval-1';
  raise notice '% [5] an insert skipped by "on conflict do nothing" adds no history', case when n = before_count then 'PASS' else 'FAIL' end;
  insert into public.agency_records (entity, record_id, payload, created_by)
  values ('Task', 'check-approval-ghost', jsonb_build_object('id', 'check-approval-ghost', 'title', 'Ghost', 'status', 'todo'), admin_id),
         ('Task', 'check-approval-ghost', jsonb_build_object('id', 'check-approval-ghost', 'title', 'Ghost again', 'status', 'review'), admin_id)
  on conflict (entity, record_id) do nothing;
  select count(*) into n from public.task_stage_events where task_id = 'check-approval-ghost';
  raise notice '% [5] only the row actually saved gets history (% rows, expected 1)', case when n = 1 then 'PASS' else 'FAIL' end, n;

  begin
    update public.task_stage_events set note = 'changed' where task_id = 'check-approval-1';
    get diagnostics n = row_count;
    failed := n = 0;
  exception when others then failed := true; end;
  raise notice '% even an admin cannot change history', case when failed then 'PASS' else 'FAIL' end;
  begin
    insert into public.task_stage_events (task_id, actor_role, to_status) values ('check-approval-1', 'admin', 'done');
    failed := false;
  exception when others then failed := true; end;
  raise notice '% nobody can add history by hand', case when failed then 'PASS' else 'FAIL' end;

  perform set_config('request.jwt.claims', json_build_object('sub', cust_id, 'role', 'authenticated', 'app_metadata', json_build_object('provider', 'email'))::text, true);
  select count(*) into n from public.task_stage_events;
  raise notice '% customers read no task history', case when n = 0 then 'PASS' else 'FAIL' end;
end;
$$;

rollback;
