-- Optional manual check of the private file rules (20270111000000_private_files.sql).
-- Run it in the Supabase SQL editor AFTER that migration. It changes nothing: it
-- only reads, and the whole script is rolled back at the end.
--
-- 1. Put three real user ids below: an admin, a staff member and a customer.
-- 2. Run the script. Each line of output says what that person can see, and
--    PASS or FAIL against what the rules should allow.

begin;

do $$
declare
  admin_id    uuid := '00000000-0000-0000-0000-000000000000'; -- an admin
  staff_id    uuid := '00000000-0000-0000-0000-000000000000'; -- a staff member
  customer_id uuid := '00000000-0000-0000-0000-000000000000'; -- a customer
  total int;
  seen int;
  expected int;
  as_user text;
begin
  select count(*) into total from storage.objects where bucket_id = 'agency-files';
  raise notice 'Files in agency-files: %', total;

  -- Signed-out visitor: nothing.
  execute 'set local role anon';
  perform set_config('request.jwt.claims', '{"role":"anon"}', true);
  select count(*) into seen from storage.objects where bucket_id = 'agency-files';
  execute 'reset role';
  raise notice 'Signed-out visitor sees % private files (expected 0): %', seen, case when seen = 0 then 'PASS' else 'FAIL' end;

  -- Admin: everything.
  as_user := json_build_object('sub', admin_id, 'role', 'authenticated')::text;
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', as_user, true);
  select count(*) into seen from storage.objects where bucket_id = 'agency-files';
  execute 'reset role';
  raise notice 'Admin sees % of % private files: %', seen, total, case when seen = total then 'PASS' else 'FAIL' end;

  -- Staff: files of records they can read, their own uploads and account photos.
  as_user := json_build_object('sub', staff_id, 'role', 'authenticated')::text;
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', as_user, true);
  select count(*) into seen from storage.objects where bucket_id = 'agency-files';
  select count(*) into expected
  from storage.objects o
  where o.bucket_id = 'agency-files'
    and (
      (storage.foldername(o.name))[3] = staff_id::text
      or (storage.foldername(o.name))[1] = 'account'
      or exists (
        select 1 from public.agency_records r -- read as the staff member: their own rules apply
        where r.entity = (storage.foldername(o.name))[1] and r.record_id = (storage.foldername(o.name))[2]
      )
    );
  execute 'reset role';
  raise notice 'Staff member sees % private files (expected %): %', seen, expected, case when seen = expected then 'PASS' else 'FAIL' end;
  select count(*) into seen from storage.objects o
  where o.bucket_id = 'agency-files' and (storage.foldername(o.name))[1] = 'Expense';
  raise notice 'Expense receipts in storage: % (staff should see none of them; included in the check above)', seen;

  -- Customer: their own account photo, and post media in their own client's PortalPosts.
  as_user := json_build_object('sub', customer_id, 'role', 'authenticated')::text;
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', as_user, true);
  select count(*) into seen from storage.objects where bucket_id = 'agency-files';
  select count(*) into expected
  from storage.objects o
  where o.bucket_id = 'agency-files'
    and (
      ((storage.foldername(o.name))[1] = 'account' and (storage.foldername(o.name))[2] = customer_id::text)
      or ((storage.foldername(o.name))[1] = 'MediaAsset' and public.portal_media_visible(o.name))
    );
  execute 'reset role';
  raise notice 'Customer sees % private files (expected %): %', seen, expected, case when seen = expected then 'PASS' else 'FAIL' end;

  -- Branding stays public; the old bucket is still public until its closing migration.
  raise notice 'agency-branding public: %', (select public from storage.buckets where id = 'agency-branding');
  raise notice 'agency-files public: % (expected false)', (select public from storage.buckets where id = 'agency-files');
  raise notice 'agency-assets public: % (true until the closing step)', (select public from storage.buckets where id = 'agency-assets');
end;
$$;

rollback;
