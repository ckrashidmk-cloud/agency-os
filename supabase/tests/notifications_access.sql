-- Optional manual check of notifications (20270116000000_notifications.sql).
-- Run it in the Supabase SQL editor AFTER that migration. Everything happens in
-- one transaction that is rolled back at the end, so nothing is kept.
--
-- 1. Put real ids below: an admin, two staff members, a customer of client A and
--    a customer of client B (all active), and the two clients' record ids.
-- 2. Run it. Each line says PASS or FAIL.

begin;

do $$
declare
  admin_id   uuid := '00000000-0000-0000-0000-000000000000'; -- an admin
  staff1_id  uuid := '00000000-0000-0000-0000-000000000000'; -- staff member 1
  staff2_id  uuid := '00000000-0000-0000-0000-000000000000'; -- staff member 2
  cust_a_id  uuid := '00000000-0000-0000-0000-000000000000'; -- a customer of client A
  cust_b_id  uuid := '00000000-0000-0000-0000-000000000000'; -- a customer of client B
  client_a   text := 'client-a-record-id';                   -- client A's record id
  client_b   text := 'client-b-record-id';                   -- client B's record id
  seen int;
  failed boolean;
  link text;
  note_id uuid;
  as_admin text := json_build_object('sub', admin_id, 'role', 'authenticated')::text;
  as_staff1 text := json_build_object('sub', staff1_id, 'role', 'authenticated')::text;
  as_staff2 text := json_build_object('sub', staff2_id, 'role', 'authenticated')::text;
  as_cust_a text := json_build_object('sub', cust_a_id, 'role', 'authenticated')::text;
  as_cust_b text := json_build_object('sub', cust_b_id, 'role', 'authenticated')::text;
begin
  -- Start clean for these people inside this transaction.
  delete from public.notifications where recipient_id in (admin_id, staff1_id, staff2_id, cust_a_id, cust_b_id);
  delete from public.notification_settings where user_id in (admin_id, staff1_id, staff2_id, cust_a_id, cust_b_id);

  -- The admin assigns a task to staff 1, then changes its due date three times.
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', as_admin, true);
  insert into public.agency_records (entity, record_id, payload)
  values ('Task', 'test-note-task', jsonb_build_object('id', 'test-note-task', 'title', 'Test logo', 'status', 'todo', 'assigned_to', staff1_id, 'client_id', client_a));
  update public.agency_records set payload = payload || '{"deadline": "2027-01-05"}' where entity = 'Task' and record_id = 'test-note-task';
  update public.agency_records set payload = payload || '{"deadline": "2027-01-06"}' where entity = 'Task' and record_id = 'test-note-task';
  update public.agency_records set payload = payload || '{"deadline": "2027-01-07"}' where entity = 'Task' and record_id = 'test-note-task';
  execute 'reset role';

  raise notice 'Staff 1 told the task is assigned: %', case when exists (select 1 from public.notifications where recipient_id = staff1_id and kind = 'task_assigned' and record_id = 'test-note-task') then 'PASS' else 'FAIL' end;
  raise notice 'The admin is not told about their own change: %', case when not exists (select 1 from public.notifications where recipient_id = admin_id and record_id = 'test-note-task') then 'PASS' else 'FAIL' end;
  select count(*) into seen from public.notifications where recipient_id = staff1_id and kind = 'task_due_changed' and record_id = 'test-note-task';
  raise notice 'Three due date changes within 10 minutes are one notification (% found): %', seen, case when seen = 1 and (select repeat_count from public.notifications where recipient_id = staff1_id and kind = 'task_due_changed' and record_id = 'test-note-task') = 3 then 'PASS' else 'FAIL' end;

  -- Staff 1 moves it to Review: admins are told; staff 1 is not told about their own move.
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', as_staff1, true);
  update public.agency_records set payload = payload || '{"status": "review"}' where entity = 'Task' and record_id = 'test-note-task';
  execute 'reset role';
  raise notice 'Admin told the task is ready for review: %', case when exists (select 1 from public.notifications where recipient_id = admin_id and kind = 'task_ready_for_review') then 'PASS' else 'FAIL' end;
  raise notice 'Staff 1 not told about their own move: %', case when not exists (select 1 from public.notifications where recipient_id = staff1_id and kind = 'task_ready_for_review') then 'PASS' else 'FAIL' end;

  -- Payslip for staff 1 approved, with amounts: the text has no amount.
  insert into public.agency_records (entity, record_id, payload)
  values ('Payslip', 'test-note-slip', jsonb_build_object('id', 'test-note-slip', 'user_id', staff1_id, 'month', '2026-12', 'status', 'draft', 'net_pay', 87654, 'basic', 87654));
  update public.agency_records set payload = payload || '{"status": "approved"}' where entity = 'Payslip' and record_id = 'test-note-slip';
  raise notice 'Staff 1 told "Your payslip for December 2026 is ready": %', case when exists (select 1 from public.notifications where recipient_id = staff1_id and kind = 'payslip_ready' and title = 'Your payslip for December 2026 is ready' and link = '/payroll') then 'PASS' else 'FAIL' end;

  -- A lead with a value, assigned to staff 2: no value in the text.
  insert into public.agency_records (entity, record_id, payload) values
    ('Lead', 'test-note-lead', jsonb_build_object('id', 'test-note-lead', 'name', 'Test cafe', 'stage', 'new', 'owner_id', staff2_id, 'helper_ids', '[]'::jsonb)),
    ('LeadValue', 'test-note-lead', jsonb_build_object('id', 'test-note-lead', 'lead_id', 'test-note-lead', 'amount', 76543, 'currency', 'INR'));
  raise notice 'Staff 2 told about the lead: %', case when exists (select 1 from public.notifications where recipient_id = staff2_id and kind = 'lead_assigned') then 'PASS' else 'FAIL' end;

  -- A quote for client A with an amount: client A's customer is told, client B's is not.
  insert into public.agency_records (entity, record_id, payload)
  values ('JobRequest', 'test-note-job', jsonb_build_object('id', 'test-note-job', 'title', 'Test brochure', 'client_id', client_a, 'status', 'submitted', 'quote_amount', 65432));
  update public.agency_records set payload = payload || jsonb_build_object('status', 'quoted', 'quote_sent_at', now()) where entity = 'JobRequest' and record_id = 'test-note-job';
  raise notice 'Admin told about the new request: %', case when exists (select 1 from public.notifications where recipient_id = admin_id and kind = 'client_request' and record_id = 'test-note-job') then 'PASS' else 'FAIL' end;
  raise notice 'Client A customer told "Your quote is ready": %', case when exists (select 1 from public.notifications where recipient_id = cust_a_id and kind = 'quote_ready' and link = '/portal/jobs/test-note-job') then 'PASS' else 'FAIL' end;
  raise notice 'Client B customer told nothing: %', case when not exists (select 1 from public.notifications where recipient_id = cust_b_id and record_id = 'test-note-job') then 'PASS' else 'FAIL' end;

  -- No private amount anywhere in any text made above.
  raise notice 'No amounts in any notification text: %', case when not exists (
    select 1 from public.notifications
    where recipient_id in (admin_id, staff1_id, staff2_id, cust_a_id, cust_b_id)
      and (title || ' ' || body) ~ '(87654|76543|65432)'
  ) then 'PASS' else 'FAIL' end;

  -- Each person reads only their own.
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', as_staff2, true);
  select count(*) into seen from public.notifications where recipient_id <> staff2_id;
  raise notice 'Staff 2 sees nobody else''s notifications: %', case when seen = 0 then 'PASS' else 'FAIL' end;
  perform set_config('request.jwt.claims', as_cust_b, true);
  select count(*) into seen from public.notifications where recipient_id <> cust_b_id;
  raise notice 'Client B customer sees nobody else''s notifications: %', case when seen = 0 then 'PASS' else 'FAIL' end;

  -- Staff 1 can mark read, and nothing else.
  perform set_config('request.jwt.claims', as_staff1, true);
  select id into note_id from public.notifications where recipient_id = staff1_id and kind = 'task_assigned' limit 1;
  update public.notifications set read_at = now() where id = note_id;
  raise notice 'Staff 1 marks their own read: %', case when (select read_at from public.notifications where id = note_id) is not null then 'PASS' else 'FAIL' end;
  failed := false;
  begin update public.notifications set title = 'Changed' where id = note_id; exception when others then failed := true; end;
  raise notice 'Changing the text is refused: %', case when failed then 'PASS' else 'FAIL' end;
  failed := false;
  begin insert into public.notifications (recipient_id, kind, record_entity, record_id, title) values (staff2_id, 'task_assigned', 'Task', 'x', 'Fake'); exception when others then failed := true; end;
  raise notice 'Adding one from the browser is refused: %', case when failed then 'PASS' else 'FAIL' end;
  failed := false;
  begin delete from public.notifications where id = note_id; exception when others then failed := true; end;
  raise notice 'Deleting one is refused: %', case when failed or exists (select 1 from public.notifications where id = note_id) then 'PASS' else 'FAIL' end;
  perform set_config('request.jwt.claims', as_staff2, true);
  update public.notifications set read_at = null where id = note_id;
  execute 'reset role';
  raise notice 'Staff 2 cannot change staff 1''s: %', case when (select read_at from public.notifications where id = note_id) is not null then 'PASS' else 'FAIL' end;

  -- Lost access: a notification for a task staff 2 cannot see does not open.
  insert into public.notifications (recipient_id, kind, record_entity, record_id, link, title)
  values (staff2_id, 'task_assigned', 'Task', 'test-note-task', '/tasks?task=test-note-task', 'Task assigned to you: Test logo')
  returning id into note_id;
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', as_staff2, true);
  link := public.open_notification(note_id);
  raise notice 'A record they can no longer see does not open: %', case when link is null then 'PASS' else 'FAIL' end;
  perform set_config('request.jwt.claims', as_staff1, true);
  select n.link into link from public.notifications n where n.recipient_id = staff1_id and n.kind = 'task_assigned' limit 1;
  raise notice 'Staff 1 opens their own task: %', case when public.open_notification((select id from public.notifications where recipient_id = staff1_id and kind = 'task_assigned' limit 1)) = '/tasks?task=test-note-task' then 'PASS' else 'FAIL' end;
  execute 'reset role';

  -- Settings are saved the way the app saves them (an upsert), twice, as staff 1.
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', as_staff1, true);
  failed := false;
  begin
    insert into public.notification_settings as s (user_id, off_kinds, updated_at) values (staff1_id, array['task_due_changed'], now())
    on conflict (user_id) do update set user_id = excluded.user_id, off_kinds = excluded.off_kinds, updated_at = excluded.updated_at;
    insert into public.notification_settings as s (user_id, off_kinds, updated_at) values (staff1_id, array['task_priority_changed'], now())
    on conflict (user_id) do update set user_id = excluded.user_id, off_kinds = excluded.off_kinds, updated_at = excluded.updated_at;
  exception when others then failed := true;
  end;
  raise notice 'Staff 1 saves their settings with upsert, first time and again: %', case when not failed and (select off_kinds from public.notification_settings where user_id = staff1_id) = array['task_priority_changed'] then 'PASS' else 'FAIL' end;
  -- ...and cannot save staff 2's, or move their own row to staff 2.
  failed := false;
  begin
    insert into public.notification_settings (user_id, off_kinds, updated_at) values (staff2_id, array['task_assigned'], now())
    on conflict (user_id) do update set user_id = excluded.user_id, off_kinds = excluded.off_kinds, updated_at = excluded.updated_at;
  exception when others then failed := true;
  end;
  raise notice 'Staff 1 cannot save staff 2''s settings: %', case when failed then 'PASS' else 'FAIL' end;
  failed := false;
  begin update public.notification_settings set user_id = staff2_id where user_id = staff1_id; exception when others then failed := true; end;
  raise notice 'Staff 1 cannot move their settings to staff 2: %', case when failed then 'PASS' else 'FAIL' end;
  execute 'reset role';

  -- Switched off: staff 1 has priority changes off and gets none.
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', as_admin, true);
  update public.agency_records set payload = payload || '{"priority": "high"}' where entity = 'Task' and record_id = 'test-note-task';
  execute 'reset role';
  raise notice 'A type switched off is not sent: %', case when not exists (select 1 from public.notifications where recipient_id = staff1_id and kind = 'task_priority_changed') then 'PASS' else 'FAIL' end;

  -- A failing notification never stops the save.
  alter table public.notifications add constraint test_block_notifications check (false) not valid;
  failed := false;
  begin
    insert into public.agency_records (entity, record_id, payload)
    values ('Task', 'test-note-task-2', jsonb_build_object('id', 'test-note-task-2', 'title', 'Second', 'status', 'todo', 'assigned_to', staff2_id));
  exception when others then failed := true;
  end;
  alter table public.notifications drop constraint test_block_notifications;
  raise notice 'The save still goes through when a notification fails: %', case when not failed and exists (select 1 from public.agency_records where entity = 'Task' and record_id = 'test-note-task-2') then 'PASS' else 'FAIL' end;

  -- Signed-out visitors reach nothing.
  execute 'set local role anon';
  perform set_config('request.jwt.claims', '{"role": "anon"}', true);
  failed := false;
  begin perform count(*) from public.notifications; exception when others then failed := true; end;
  raise notice 'Signed-out visitors cannot read notifications: %', case when failed then 'PASS' else 'FAIL' end;
  failed := false;
  begin perform public.my_notifications(false); exception when others then failed := true; end;
  raise notice 'Signed-out visitors cannot list them: %', case when failed then 'PASS' else 'FAIL' end;
  execute 'reset role';
end;
$$;

rollback;
