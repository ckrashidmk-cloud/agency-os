-- Optional manual check of the lead rules (20270112000000_leads.sql).
-- Run it in the Supabase SQL editor AFTER that migration. It adds two test leads
-- inside a transaction and rolls everything back at the end, so nothing is kept.
--
-- 1. Put four real user ids below: an admin, two staff members and a customer.
-- 2. Run it. Each line says PASS or FAIL.

begin;

do $$
declare
  admin_id    uuid := '00000000-0000-0000-0000-000000000000'; -- an admin
  owner_id    uuid := '00000000-0000-0000-0000-000000000000'; -- staff: owns the test lead
  helper_id   uuid := '00000000-0000-0000-0000-000000000000'; -- staff: also working on it
  customer_id uuid := '00000000-0000-0000-0000-000000000000'; -- a customer
  seen int;
  failed boolean;
  as_user text;
begin
  -- Two test leads, added as the database owner: one with a helper, one not.
  insert into public.agency_records (entity, record_id, payload) values
    ('Lead', 'test-lead-1', jsonb_build_object('id', 'test-lead-1', 'name', 'Test lead', 'stage', 'new', 'owner_id', owner_id, 'helper_ids', jsonb_build_array(helper_id))),
    ('Lead', 'test-lead-2', jsonb_build_object('id', 'test-lead-2', 'name', 'Other lead', 'stage', 'new', 'owner_id', admin_id, 'helper_ids', '[]'::jsonb)),
    ('LeadValue', 'test-lead-1', jsonb_build_object('id', 'test-lead-1', 'lead_id', 'test-lead-1', 'amount', 5000, 'currency', 'INR'));

  raise notice 'Value owner set from the lead: %', case when (select payload ->> 'owner_id' from public.agency_records where entity = 'LeadValue' and record_id = 'test-lead-1') = owner_id::text then 'PASS' else 'FAIL' end;
  raise notice 'Adding a lead logged "created": %', case when exists (select 1 from public.agency_records where entity = 'LeadActivity' and payload ->> 'lead_id' = 'test-lead-1' and payload ->> 'type' = 'created') then 'PASS' else 'FAIL' end;

  -- Owner: sees the lead and its value, not the other lead.
  as_user := json_build_object('sub', owner_id, 'role', 'authenticated')::text;
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', as_user, true);
  select count(*) into seen from public.agency_records where entity = 'Lead' and record_id like 'test-lead-%';
  raise notice 'Owner sees % of 2 test leads (expected 1): %', seen, case when seen = 1 then 'PASS' else 'FAIL' end;
  select count(*) into seen from public.agency_records where entity = 'LeadValue' and record_id = 'test-lead-1';
  raise notice 'Owner sees the value: %', case when seen = 1 then 'PASS' else 'FAIL' end;
  -- Owner may not add a helper.
  failed := false;
  begin
    update public.agency_records set payload = payload || '{"helper_ids": []}'::jsonb where entity = 'Lead' and record_id = 'test-lead-1';
  exception when others then failed := true;
  end;
  raise notice 'Staff changing who works on a lead is refused: %', case when failed then 'PASS' else 'FAIL' end;
  -- Lost without a reason is refused.
  failed := false;
  begin
    update public.agency_records set payload = payload || '{"stage": "lost"}'::jsonb where entity = 'Lead' and record_id = 'test-lead-1';
  exception when others then failed := true;
  end;
  raise notice 'Lost without a reason is refused: %', case when failed then 'PASS' else 'FAIL' end;
  -- Writing stage history by hand is refused.
  failed := false;
  begin
    insert into public.agency_records (entity, record_id, payload) values ('LeadActivity', 'test-fake', jsonb_build_object('lead_id', 'test-lead-1', 'type', 'stage', 'by', owner_id));
  exception when others then failed := true;
  end;
  raise notice 'Fake stage history is refused: %', case when failed then 'PASS' else 'FAIL' end;
  execute 'reset role';

  -- Helper: sees the lead, never the value.
  as_user := json_build_object('sub', helper_id, 'role', 'authenticated')::text;
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', as_user, true);
  select count(*) into seen from public.agency_records where entity = 'Lead' and record_id = 'test-lead-1';
  raise notice 'Helper sees the lead: %', case when seen = 1 then 'PASS' else 'FAIL' end;
  select count(*) into seen from public.agency_records where entity = 'LeadValue' and record_id = 'test-lead-1';
  raise notice 'Helper does not see the value: %', case when seen = 0 then 'PASS' else 'FAIL' end;
  select count(*) into seen from public.agency_records where entity = 'LeadActivity' and payload ->> 'lead_id' = 'test-lead-1';
  raise notice 'Helper sees the lead''s history: %', case when seen > 0 then 'PASS' else 'FAIL' end;
  execute 'reset role';

  -- Admin: everything.
  as_user := json_build_object('sub', admin_id, 'role', 'authenticated')::text;
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', as_user, true);
  select count(*) into seen from public.agency_records where entity in ('Lead', 'LeadValue') and record_id like 'test-lead-%';
  raise notice 'Admin sees both leads and the value (expected 3): %', case when seen = 3 then 'PASS' else 'FAIL' end;
  execute 'reset role';

  -- Customer and signed-out visitor: nothing.
  as_user := json_build_object('sub', customer_id, 'role', 'authenticated')::text;
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', as_user, true);
  select count(*) into seen from public.agency_records where entity in ('Lead', 'LeadValue', 'LeadActivity');
  raise notice 'Customer sees no lead records: %', case when seen = 0 then 'PASS' else 'FAIL' end;
  execute 'reset role';
  execute 'set local role anon';
  perform set_config('request.jwt.claims', '{"role":"anon"}', true);
  select count(*) into seen from public.agency_records where entity in ('Lead', 'LeadValue', 'LeadActivity');
  raise notice 'Signed-out visitor sees no lead records: %', case when seen = 0 then 'PASS' else 'FAIL' end;
  execute 'reset role';
end;
$$;

rollback;
