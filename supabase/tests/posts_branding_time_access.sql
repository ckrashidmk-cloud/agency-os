-- Optional manual check of 20270115000000_posts_branding_invoiced_time.sql.
-- Run it in the Supabase SQL editor AFTER that migration. It adds test records
-- inside a transaction and rolls everything back at the end, so nothing is kept.
--
-- 1. Put three real user ids below: an admin, a staff member and an active customer.
-- 2. Run it. Each line says PASS or FAIL.

begin;

do $$
declare
  admin_id    uuid := '00000000-0000-0000-0000-000000000000'; -- an admin
  staff_id    uuid := '00000000-0000-0000-0000-000000000000'; -- a staff member (not an admin)
  customer_id uuid := '00000000-0000-0000-0000-000000000000'; -- an active customer
  seen int;
  failed boolean;
  stamp timestamptz;
  branding jsonb;
  log jsonb := jsonb_build_object('id', 'test-log-1', 'task_id', 'test-task', 'user_id', staff_id::text, 'is_billable', true,
    'duration_minutes', 60, 'start_time', '2026-12-01T09:00:00Z', 'end_time', '2026-12-01T10:00:00Z');
begin
  -- Admin --------------------------------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', admin_id, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';

  -- 1. A post cannot go to the client without a caption and an image or video.
  failed := false;
  begin
    insert into public.agency_records (entity, record_id, payload) values ('SocialPost', 'test-post-empty',
      jsonb_build_object('id', 'test-post-empty', 'title', 'Empty', 'caption', '', 'workflow_stage', 'client_approval', 'status', 'client_review'));
  exception when check_violation then failed := true;
  end;
  raise notice 'An empty post cannot go to client approval, even for an admin: %', case when failed then 'PASS' else 'FAIL' end;

  failed := false;
  begin
    insert into public.agency_records (entity, record_id, payload) values ('SocialPost', 'test-post-text',
      jsonb_build_object('id', 'test-post-text', 'title', 'Text only', 'caption', 'Happy new year', 'no_media_needed', true, 'workflow_stage', 'client_approval', 'status', 'client_review'));
  exception when others then failed := true;
  end;
  raise notice 'An admin can send a text-only post with "No image needed": %', case when not failed then 'PASS' else 'FAIL' end;

  -- 3. Time: the admin links it to an invoice; cancelling the invoice releases it.
  insert into public.agency_records (entity, record_id, payload) values ('TimeLog', 'test-log-1', log);
  insert into public.agency_records (entity, record_id, payload) values ('Invoice', 'test-inv-1', '{"id": "test-inv-1", "status": "draft", "is_template": false}'::jsonb);
  update public.agency_records set payload = payload || '{"invoice_id": "test-inv-1"}'::jsonb where entity = 'TimeLog' and record_id = 'test-log-1';
  select count(*) into seen from public.agency_records where entity = 'TimeLog' and record_id = 'test-log-1' and payload ->> 'invoice_id' = 'test-inv-1';
  raise notice 'Admin links time to an invoice: %', case when seen = 1 then 'PASS' else 'FAIL' end;

  -- 7. Every write gets a new change time, whatever the app sends.
  select updated_at into stamp from public.agency_records where entity = 'TimeLog' and record_id = 'test-log-1';
  update public.agency_records set payload = payload || '{"description": "touched"}'::jsonb, updated_at = '2000-01-01' where entity = 'TimeLog' and record_id = 'test-log-1';
  select count(*) into seen from public.agency_records where entity = 'TimeLog' and record_id = 'test-log-1' and updated_at > stamp;
  raise notice 'Every update gets a new change time: %', case when seen = 1 then 'PASS' else 'FAIL' end;
  execute 'reset role';

  -- Staff --------------------------------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', staff_id, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';

  failed := false;
  begin
    update public.agency_records set payload = payload || '{"duration_minutes": 600}'::jsonb where entity = 'TimeLog' and record_id = 'test-log-1';
  exception when insufficient_privilege then failed := true;
  end;
  raise notice 'Staff cannot edit invoiced time: %', case when failed then 'PASS' else 'FAIL' end;

  failed := false;
  begin
    update public.agency_records set payload = payload - 'invoice_id' where entity = 'TimeLog' and record_id = 'test-log-1';
  exception when insufficient_privilege then failed := true;
  end;
  raise notice 'Staff cannot remove the invoice link: %', case when failed then 'PASS' else 'FAIL' end;

  failed := false;
  begin
    insert into public.agency_records (entity, record_id, payload) values ('TimeLog', 'test-log-staff', log || '{"id": "test-log-staff", "already_invoiced": true}'::jsonb);
  exception when insufficient_privilege then failed := true;
  end;
  raise notice 'Staff cannot mark time as already invoiced: %', case when failed then 'PASS' else 'FAIL' end;

  failed := false;
  begin
    update public.agency_records set payload = payload || '{"no_media_needed": false}'::jsonb where entity = 'SocialPost' and record_id = 'test-post-text';
    get diagnostics seen = row_count;
    failed := seen = 0; -- not allowed to change this post at all also counts as refused
  exception when insufficient_privilege then failed := true;
  end;
  raise notice 'Staff cannot choose "No image needed": %', case when failed then 'PASS' else 'FAIL' end;

  failed := false;
  begin
    perform public.portal_branding();
  exception when insufficient_privilege then failed := true;
  end;
  raise notice 'Staff do not get the portal branding function: %', case when failed then 'PASS' else 'FAIL' end;
  execute 'reset role';

  -- Admin cancels the invoice: the time is released.
  perform set_config('request.jwt.claims', json_build_object('sub', admin_id, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  update public.agency_records set payload = payload || '{"status": "cancelled"}'::jsonb where entity = 'Invoice' and record_id = 'test-inv-1';
  select count(*) into seen from public.agency_records where entity = 'TimeLog' and record_id = 'test-log-1' and coalesce(payload ->> 'invoice_id', '') = '';
  raise notice 'Cancelling an invoice releases its time: %', case when seen = 1 then 'PASS' else 'FAIL' end;

  -- A revised invoice: cancelling the original moves the time to the new one.
  insert into public.agency_records (entity, record_id, payload) values ('Invoice', 'test-inv-2', '{"id": "test-inv-2", "status": "sent"}'::jsonb);
  insert into public.agency_records (entity, record_id, payload) values ('Invoice', 'test-inv-3', '{"id": "test-inv-3", "status": "sent"}'::jsonb);
  update public.agency_records set payload = payload || '{"invoice_id": "test-inv-2"}'::jsonb where entity = 'TimeLog' and record_id = 'test-log-1';
  update public.agency_records set payload = payload || '{"status": "cancelled", "replaced_by_invoice_id": "test-inv-3"}'::jsonb where entity = 'Invoice' and record_id = 'test-inv-2';
  select count(*) into seen from public.agency_records where entity = 'TimeLog' and record_id = 'test-log-1' and payload ->> 'invoice_id' = 'test-inv-3';
  raise notice 'Revising an invoice moves its time to the new invoice: %', case when seen = 1 then 'PASS' else 'FAIL' end;
  execute 'reset role';

  -- Customer -----------------------------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', customer_id, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  branding := public.portal_branding();
  raise notice 'Customer gets only the name, logo and colours: %',
    case when (select array_agg(key order by key) from jsonb_object_keys(branding) as key)
      = array['accent_hex', 'logo_url', 'primary_hex', 'secondary_hex', 'workspace_name'] then 'PASS' else 'FAIL' end;
  select count(*) into seen from public.agency_records where entity in ('WorkspaceSettings', 'TimeLog');
  raise notice 'Customer still cannot read the settings or time records: %', case when seen = 0 then 'PASS' else 'FAIL' end;
  execute 'reset role';

  -- Signed-out visitor ---------------------------------------------------------
  perform set_config('request.jwt.claims', '{"role":"anon"}', true);
  execute 'set local role anon';
  failed := false;
  begin
    perform public.portal_branding();
  exception when insufficient_privilege then failed := true;
  end;
  raise notice 'Signed-out visitor cannot call the portal branding function: %', case when failed then 'PASS' else 'FAIL' end;
  execute 'reset role';
end;
$$;

rollback;
