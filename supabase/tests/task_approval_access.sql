-- Optional manual check of task approval (20270119000000_task_approval.sql).
-- Run it in the Supabase SQL editor AFTER that migration. Everything happens in one
-- transaction that is rolled back at the end, so nothing is kept.
--
-- 1. Put real ids below (all active): an admin; a staff member (the assignee) whose
--    Reporting manager is the manager below; their manager; another staff member to
--    act as reviewer; an unrelated staff member (not their manager, not the
--    reviewer); and a customer.
-- 2. Run it. Each line says PASS or FAIL.

begin;

do $$
declare
  admin_id    uuid := '00000000-0000-0000-0000-000000000000'; -- an admin
  assignee_id uuid := '00000000-0000-0000-0000-000000000000'; -- staff: does the work
  manager_id  uuid := '00000000-0000-0000-0000-000000000000'; -- the assignee's reporting manager
  reviewer_id uuid := '00000000-0000-0000-0000-000000000000'; -- staff: the task's reviewer
  other_id    uuid := '00000000-0000-0000-0000-000000000000'; -- unrelated staff
  cust_id     uuid := '00000000-0000-0000-0000-000000000000'; -- a customer
  claims text;
  failed boolean;
  message text;
  n integer;
  p jsonb;
begin
  execute 'set local role authenticated';

  -- Test tasks, made by the admin.
  perform set_config('request.jwt.claims', json_build_object('sub', admin_id, 'role', 'authenticated')::text, true);
  insert into public.agency_records (entity, record_id, payload, created_by) values
    ('Task', 'check-approval-1', jsonb_build_object('id', 'check-approval-1', 'title', 'Approval check', 'status', 'in_progress', 'assigned_to', assignee_id::text, 'reviewer_id', reviewer_id::text), admin_id),
    ('Task', 'check-approval-2', jsonb_build_object('id', 'check-approval-2', 'title', 'Admin own', 'status', 'todo', 'assigned_to', admin_id::text), admin_id);

  -- 1. The assignee.
  perform set_config('request.jwt.claims', json_build_object('sub', assignee_id, 'role', 'authenticated')::text, true);
  begin
    insert into public.agency_records (entity, record_id, payload, created_by)
    values ('Task', 'check-approval-new', jsonb_build_object('id', 'check-approval-new', 'title', 'New', 'status', 'done', 'assigned_to', assignee_id::text), assignee_id);
    failed := false;
  exception when others then failed := sqlstate = '42501'; message := sqlerrm; end;
  raise notice '% staff cannot create a task as Done: %', case when failed then 'PASS' else 'FAIL' end, message;

  begin
    update public.agency_records set payload = payload || '{"status":"done"}' where entity = 'Task' and record_id = 'check-approval-1';
    failed := false;
  exception when others then failed := sqlstate = '42501'; message := sqlerrm; end;
  raise notice '% the assignee cannot skip to Done: %', case when failed then 'PASS' else 'FAIL' end, message;

  update public.agency_records set payload = payload || '{"status":"review"}' where entity = 'Task' and record_id = 'check-approval-1';
  get diagnostics n = row_count;
  raise notice '% the assignee moves the task to Review', case when n = 1 then 'PASS' else 'FAIL' end;

  begin
    update public.agency_records set payload = payload || '{"status":"done"}' where entity = 'Task' and record_id = 'check-approval-1';
    failed := false;
  exception when others then failed := sqlstate = '42501'; message := sqlerrm; end;
  raise notice '% the assignee cannot approve their own task: %', case when failed then 'PASS' else 'FAIL' end, message;

  begin
    update public.agency_records set payload = payload || jsonb_build_object('reviewer_id', other_id::text) where entity = 'Task' and record_id = 'check-approval-1';
    get diagnostics n = row_count;
    failed := n = 0;
  exception when others then failed := sqlstate = '42501'; message := sqlerrm; end;
  raise notice '% the assignee cannot swap the reviewer while in Review', case when failed then 'PASS' else 'FAIL' end;

  -- 2. Unrelated staff.
  perform set_config('request.jwt.claims', json_build_object('sub', other_id, 'role', 'authenticated')::text, true);
  begin
    update public.agency_records set payload = payload || '{"status":"done"}' where entity = 'Task' and record_id = 'check-approval-1';
    get diagnostics n = row_count;
    failed := n = 0;
  exception when others then failed := sqlstate = '42501'; end;
  raise notice '% unrelated staff cannot approve', case when failed then 'PASS' else 'FAIL' end;
  select count(*) into n from public.task_stage_events where task_id = 'check-approval-1';
  raise notice '% unrelated staff cannot read its history', case when n = 0 then 'PASS' else 'FAIL' end;

  -- 3. The reviewer sends it back, then approves it.
  perform set_config('request.jwt.claims', json_build_object('sub', reviewer_id, 'role', 'authenticated')::text, true);
  begin
    update public.agency_records set payload = payload || '{"status":"in_progress"}' where entity = 'Task' and record_id = 'check-approval-1';
    failed := false;
  exception when others then failed := sqlstate = '23514'; message := sqlerrm; end;
  raise notice '% sending back without a reason is refused: %', case when failed then 'PASS' else 'FAIL' end, message;

  update public.agency_records set payload = payload || '{"status":"in_progress","stage_note":"Check: logo too small"}' where entity = 'Task' and record_id = 'check-approval-1'
  returning payload into p;
  raise notice '% the reason is kept on the task for the assignee', case when p ->> 'review_note' = 'Check: logo too small' and not p ? 'stage_note' then 'PASS' else 'FAIL' end;

  perform set_config('request.jwt.claims', json_build_object('sub', assignee_id, 'role', 'authenticated')::text, true);
  update public.agency_records set payload = payload || '{"status":"review"}' where entity = 'Task' and record_id = 'check-approval-1';

  perform set_config('request.jwt.claims', json_build_object('sub', reviewer_id, 'role', 'authenticated')::text, true);
  update public.agency_records set payload = payload || '{"status":"done"}' where entity = 'Task' and record_id = 'check-approval-1'
  returning payload into p;
  raise notice '% the reviewer approves it to Done', case when p ->> 'status' = 'done' and not p ? 'review_note' then 'PASS' else 'FAIL' end;

  -- 4. Reopening: not the assignee; the manager may.
  perform set_config('request.jwt.claims', json_build_object('sub', assignee_id, 'role', 'authenticated')::text, true);
  begin
    update public.agency_records set payload = payload || '{"status":"in_progress"}' where entity = 'Task' and record_id = 'check-approval-1';
    failed := false;
  exception when others then failed := sqlstate = '42501'; end;
  raise notice '% the assignee cannot reopen a Done task', case when failed then 'PASS' else 'FAIL' end;
  perform set_config('request.jwt.claims', json_build_object('sub', manager_id, 'role', 'authenticated')::text, true);
  update public.agency_records set payload = payload || '{"status":"in_progress"}' where entity = 'Task' and record_id = 'check-approval-1';
  get diagnostics n = row_count;
  raise notice '% the assignee''s manager can reopen it', case when n = 1 then 'PASS' else 'FAIL' end;

  -- 5. Admin finishing their own task.
  perform set_config('request.jwt.claims', json_build_object('sub', admin_id, 'role', 'authenticated')::text, true);
  update public.agency_records set payload = payload || '{"status":"done"}' where entity = 'Task' and record_id = 'check-approval-2';
  select count(*) into n from public.task_stage_events
  where task_id = 'check-approval-2' and to_status = 'done' and self_finished and note = 'Finished by admin, no separate review';
  raise notice '% an admin finishing their own task is recorded as no separate review', case when n = 1 then 'PASS' else 'FAIL' end;

  -- 6. History.
  select count(*) into n from public.task_stage_events where task_id = 'check-approval-1';
  raise notice '% every stage change was recorded (% rows, expected 6)', case when n = 6 then 'PASS' else 'FAIL' end, n;
  select count(*) into n from public.task_stage_events
  where task_id = 'check-approval-1' and actor_id = reviewer_id and actor_role = 'reviewer' and from_status = 'review' and to_status = 'in_progress' and note = 'Check: logo too small';
  raise notice '% the send-back names the reviewer, their role, both stages and the reason', case when n = 1 then 'PASS' else 'FAIL' end;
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

  perform set_config('request.jwt.claims', json_build_object('sub', cust_id, 'role', 'authenticated')::text, true);
  select count(*) into n from public.task_stage_events;
  raise notice '% customers read no task history', case when n = 0 then 'PASS' else 'FAIL' end;
end;
$$;

rollback;
