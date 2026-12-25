-- Optional manual check of the request link rules (20270113000000_request_links.sql).
-- Run it in the Supabase SQL editor AFTER that migration. It works inside a
-- transaction and rolls everything back at the end, so nothing is kept.
--
-- 1. Put three real user ids below: an admin, a staff member and a customer.
--    It uses the first two clients it finds.
-- 2. Run it. Each line says PASS or FAIL.

begin;

do $$
declare
  admin_id    uuid := '00000000-0000-0000-0000-000000000000'; -- an admin
  staff_id    uuid := '00000000-0000-0000-0000-000000000000'; -- a staff member
  customer_id uuid := '00000000-0000-0000-0000-000000000000'; -- a customer
  client_a text;
  client_b text;
  code_a text;
  code_b text;
  old_code text;
  seen int;
  failed boolean;
  started record;
  answer text;
  index int;
begin
  select record_id into client_a from public.agency_records where entity = 'Client' order by created_at limit 1;
  select record_id into client_b from public.agency_records where entity = 'Client' order by created_at offset 1 limit 1;
  if client_b is null then raise exception 'This check needs two clients.'; end if;

  -- As admin: make links for both clients.
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', json_build_object('sub', admin_id, 'role', 'authenticated')::text, true);
  select code into code_a from public.admin_request_link(client_a);
  select code into code_b from public.admin_request_link(client_b);
  raise notice 'Codes are 64 characters and hold no client id: %',
    case when length(code_a) = 64 and position(client_a in code_a) = 0 then 'PASS' else 'FAIL' end;
  select count(*) into seen from public.client_request_links where client_id in (client_a, client_b);
  raise notice 'Admin can read link codes: %', case when seen = 2 then 'PASS' else 'FAIL' end;
  execute 'reset role';

  -- Staff and customers: no codes, and cannot manage links.
  foreach answer in array array[staff_id::text, customer_id::text] loop
    execute 'set local role authenticated';
    perform set_config('request.jwt.claims', json_build_object('sub', answer, 'role', 'authenticated')::text, true);
    select count(*) into seen from public.client_request_links;
    raise notice '% cannot read link codes: %', case when answer = staff_id::text then 'Staff' else 'Customer' end, case when seen = 0 then 'PASS' else 'FAIL' end;
    failed := false;
    begin
      perform public.admin_new_request_link(client_a);
    exception when others then failed := true;
    end;
    raise notice '% cannot make a new link: %', case when answer = staff_id::text then 'Staff' else 'Customer' end, case when failed then 'PASS' else 'FAIL' end;
    failed := false;
    begin
      perform public.request_link_start(code_a);
    exception when others then failed := true;
    end;
    raise notice '% cannot call the link functions directly: %', case when answer = staff_id::text then 'Staff' else 'Customer' end, case when failed then 'PASS' else 'FAIL' end;
    failed := false;
    begin
      perform 1 from public.request_link_sessions;
    exception when others then failed := true;
    end;
    raise notice '% cannot read upload sessions: %', case when answer = staff_id::text then 'Staff' else 'Customer' end, case when failed then 'PASS' else 'FAIL' end;
    execute 'reset role';
  end loop;

  -- Signed-out visitor: no tables, no functions.
  execute 'set local role anon';
  perform set_config('request.jwt.claims', '{"role":"anon"}', true);
  failed := false;
  begin
    perform 1 from public.client_request_links;
  exception when others then failed := true;
  end;
  raise notice 'Signed-out visitor cannot read link codes: %', case when failed then 'PASS' else 'FAIL' end;
  failed := false;
  begin
    perform public.request_link_info(code_a);
  exception when others then failed := true;
  end;
  raise notice 'Signed-out visitor cannot call the link functions directly: %', case when failed then 'PASS' else 'FAIL' end;
  execute 'reset role';

  -- As the server function (database owner here): send one request.
  select * into started from public.request_link_start(code_a);
  answer := public.request_link_finish(started.session_id, code_a, 'Test request', 'Test message', '', '[]'::jsonb);
  raise notice 'A link sends a submitted request for its own client: %',
    case when answer is null and exists (
      select 1 from public.agency_records where entity = 'JobRequest' and record_id = started.job_id
        and payload ->> 'client_id' = client_a and payload ->> 'status' = 'submitted' and payload ->> 'source' = 'link'
    ) then 'PASS' else 'FAIL' end;

  -- Another client's code cannot finish client A's upload.
  select * into started from public.request_link_start(code_a);
  answer := public.request_link_finish(started.session_id, code_b, 'Test', 'Test', '', '[]'::jsonb);
  raise notice 'A link cannot send for another client: %', case when answer = 'invalid' then 'PASS' else 'FAIL' end;

  -- Files from outside the request's own folder are refused.
  answer := public.request_link_finish(started.session_id, code_a, 'Test', 'Test', '', '[{"key":"other-job/link/x.pdf"}]'::jsonb);
  raise notice 'Files from another request are refused: %', case when answer = 'files' then 'PASS' else 'FAIL' end;

  -- Make new link: the old code stops working, with the same answer as a wrong code.
  old_code := code_a;
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', json_build_object('sub', admin_id, 'role', 'authenticated')::text, true);
  code_a := public.admin_new_request_link(client_a);
  execute 'reset role';
  raise notice 'Old link stops working after Make new link: %',
    case when not (select valid from public.request_link_info(old_code))
      and (select error from public.request_link_start(old_code)) = 'invalid'
      and (select error from public.request_link_start(repeat('e', 64))) = 'invalid' then 'PASS' else 'FAIL' end;

  -- Turn off link.
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', json_build_object('sub', admin_id, 'role', 'authenticated')::text, true);
  perform public.admin_set_request_link_enabled(client_b, false);
  execute 'reset role';
  raise notice 'A turned-off link stops working: %', case when (select error from public.request_link_start(code_b)) = 'invalid' then 'PASS' else 'FAIL' end;

  -- Limit: 10 sent in an hour (one already sent above).
  for index in 1..9 loop
    select * into started from public.request_link_start(code_a);
    perform public.request_link_finish(started.session_id, code_a, 'Test', 'Test', '', '[]'::jsonb);
  end loop;
  raise notice 'The 11th request in an hour is refused: %', case when (select error from public.request_link_start(code_a)) = 'limit' then 'PASS' else 'FAIL' end;

  -- Started uploads, never sent: at most 40 a day. Ten are made to look an hour
  -- old so the hourly limits do not answer first.
  delete from public.request_link_sessions where client_id = client_a;
  insert into public.request_link_sessions (client_id, job_id, created_at)
  select client_a, 'test-start-' || n, now() - interval '2 hours' from generate_series(1, 39) n;
  select * into started from public.request_link_start(code_a);
  raise notice 'The 40th started upload in a day is allowed: %', case when started.session_id is not null then 'PASS' else 'FAIL' end;
  raise notice 'The 41st started upload in a day is refused: %', case when (select error from public.request_link_start(code_a)) = 'limit' then 'PASS' else 'FAIL' end;

  -- Clean-up hands over at most 20 stale sessions at a time and keeps the rest.
  update public.request_link_sessions set expires_at = now() - interval '1 minute', finished_at = null where client_id = client_a;
  select count(*) into seen from public.request_link_take_stale_sessions();
  raise notice 'Clean-up takes 20 stale sessions at a time: %', case when seen = 20 then 'PASS' else 'FAIL' end;
  select count(*) into seen from public.request_link_sessions where client_id = client_a;
  raise notice 'The other stale sessions stay for the next start: %', case when seen = 20 then 'PASS' else 'FAIL' end;

  -- A link stops working when its client is deleted.
  insert into public.agency_records (entity, record_id, payload)
  values ('Client', 'test-request-link-client', '{"id": "test-request-link-client", "company_name": "Test client"}'::jsonb);
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', json_build_object('sub', admin_id, 'role', 'authenticated')::text, true);
  select code into old_code from public.admin_request_link('test-request-link-client');
  execute 'reset role';
  delete from public.agency_records where entity = 'Client' and record_id = 'test-request-link-client';
  raise notice 'A deleted client''s link stops working: %',
    case when not (select valid from public.request_link_info(old_code))
      and (select error from public.request_link_start(old_code)) = 'invalid' then 'PASS' else 'FAIL' end;
end;
$$;

rollback;
