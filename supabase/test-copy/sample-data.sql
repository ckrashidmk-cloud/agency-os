-- Agency OS test copy: SAMPLE DATA ONLY. Made-up agency, clients and people; every email
-- ends in @example.com, a domain reserved for examples that never receives mail.
--
-- Run ONLY on the AGENCY OS - TEST project (isoonryhbsllsliazpli), in SQL Editor, after setup.sql and after adding
-- the six test logins (Authentication → Users → Add user → Create new user, "Auto Confirm
-- User" ticked, so no email is sent):
--   test-admin@example.com     admin
--   test-manager@example.com   staff, manager of staff1 and staff2
--   test-staff1@example.com    staff
--   test-staff2@example.com    staff
--   test-customer1@example.com customer of North Star Cafe (group A)
--   test-customer2@example.com customer of Blue Lotus Interiors (group B)
--
-- It stops before changing anything unless setup.sql's marker is there, all six logins
-- exist, and the sample data has not been loaded yet. One transaction: an error anywhere
-- leaves the database as it was.
--
-- Every record has payload.sample_group 'A' or 'B'. Group B becomes the second agency
-- in the later two-workspace tests (docs/workspaces-plan.md, section 5). Until then every
-- record, of both groups, is in workspace 1.

begin;

do $guard$
begin
  if to_regclass('test_copy.marker') is null then
    raise exception 'STOPPED: this is not the Agency OS test copy (the marker left by setup.sql is missing). Nothing was changed.'
      using hint = 'Run this file only on the AGENCY OS - TEST project (isoonryhbsllsliazpli), after setup.sql.';
  end if;
end
$guard$;

do $sample$
declare
  wanted text[] := array['test-admin@example.com', 'test-manager@example.com', 'test-staff1@example.com',
    'test-staff2@example.com', 'test-customer1@example.com', 'test-customer2@example.com'];
  missing text;
  admin_id uuid; manager_id uuid; staff1_id uuid; staff2_id uuid; customer1_id uuid; customer2_id uuid;
  today date := current_date;
begin
  if (select sample_loaded_at from test_copy.marker limit 1) is not null then
    raise exception 'STOPPED: the sample data is already loaded. Nothing was changed.';
  end if;

  select string_agg(w.email, ', ' order by w.n) into missing
  from unnest(wanted) with ordinality as w(email, n)
  where not exists (select 1 from auth.users u where lower(u.email) = w.email);
  if missing is not null then
    raise exception 'STOPPED: add these test logins first (Authentication → Users → Add user, Auto Confirm ticked): %. Nothing was changed.', missing;
  end if;

  select id into admin_id from auth.users where lower(email) = 'test-admin@example.com';
  select id into manager_id from auth.users where lower(email) = 'test-manager@example.com';
  select id into staff1_id from auth.users where lower(email) = 'test-staff1@example.com';
  select id into staff2_id from auth.users where lower(email) = 'test-staff2@example.com';
  select id into customer1_id from auth.users where lower(email) = 'test-customer1@example.com';
  select id into customer2_id from auth.users where lower(email) = 'test-customer2@example.com';

  -- One record. Group A or B, made by the admin, in workspace 1 (both groups, for now).
  create function pg_temp.rec(entity text, record_id text, payload jsonb, creator uuid) returns void language sql as $f$
    insert into public.agency_records (workspace_id, entity, record_id, payload, created_by)
    values (public.workspace_one_id(), entity, record_id, payload || jsonb_build_object('id', record_id), creator);
  $f$;

  -- Settings for the sample agency.
  perform pg_temp.rec('WorkspaceSettings', 'sample-workspace', jsonb_build_object(
    'workspace_name', 'Sample Agency (TEST)', 'default_currency', 'INR', 'sample_group', 'A'), admin_id);

  -- Clients first: customers link to one.
  perform pg_temp.rec('Client', 'sample-a-client-1', '{"company_name":"North Star Cafe","contact_person":"Asha Test","email":"northstar@example.com","phone":"+91 90000 00001","status":"active","industry":"Food","currency":"INR","sample_group":"A"}', admin_id);
  perform pg_temp.rec('Client', 'sample-a-client-2', '{"company_name":"Green Leaf Clinic","contact_person":"Ravi Test","email":"greenleaf@example.com","status":"active","industry":"Health","currency":"INR","sample_group":"A"}', admin_id);
  perform pg_temp.rec('Client', 'sample-a-client-3', '{"company_name":"Desert Rose Trading","contact_person":"Omar Test","email":"desertrose@example.com","status":"active","industry":"Retail","currency":"AED","sample_group":"A"}', admin_id);
  perform pg_temp.rec('Client', 'sample-b-client-1', '{"company_name":"Blue Lotus Interiors","contact_person":"Meera Test","email":"bluelotus@example.com","status":"active","industry":"Interiors","currency":"INR","sample_group":"B"}', admin_id);
  perform pg_temp.rec('Client', 'sample-b-client-2', '{"company_name":"Harbour Fitness","contact_person":"Sam Test","email":"harbour@example.com","status":"active","industry":"Fitness","currency":"INR","sample_group":"B"}', admin_id);
  perform pg_temp.rec('Client', 'sample-b-client-3', '{"company_name":"Silver Line Logistics","contact_person":"Nina Test","email":"silverline@example.com","status":"lead","industry":"Logistics","currency":"INR","sample_group":"B"}', admin_id);

  -- People: activate the logins the way an admin does.
  update public.agency_profiles set role = 'admin', status = 'active', full_name = 'Test Admin' where id = admin_id;
  update public.agency_profiles set role = 'user', status = 'active', full_name = 'Test Manager' where id = manager_id;
  update public.agency_profiles set role = 'user', status = 'active', full_name = 'Test Staff One' where id = staff1_id;
  update public.agency_profiles set role = 'user', status = 'active', full_name = 'Test Staff Two' where id = staff2_id;
  -- Customers: linked to their client, as accepting a customer invitation does.
  update public.agency_profiles set role = 'customer', status = 'active', client_record_id = 'sample-a-client-1', customer_owner = true, full_name = 'Test Customer One' where id = customer1_id;
  update public.agency_profiles set role = 'customer', status = 'active', client_record_id = 'sample-b-client-1', customer_owner = true, full_name = 'Test Customer Two' where id = customer2_id;
  delete from public.agency_records where entity = 'User' and record_id in (customer1_id::text, customer2_id::text);

  -- From here on, save as the test admin, as an admin would in the app: the database's
  -- own rules (pay details only by an admin, and the rest) apply to every record below.
  perform set_config('request.jwt.claims', jsonb_build_object('sub', admin_id::text, 'role', 'authenticated',
    'app_metadata', jsonb_build_object('provider', 'email'))::text, true);

  -- Job details and pay, saved as the admin.
  update public.agency_records set payload = payload || jsonb_build_object('role', 'admin', 'status', 'active', 'full_name', 'Test Admin', 'job_title', 'Director', 'monthly_salary', 150000, 'sample_group', 'A')
    where entity = 'User' and record_id = admin_id::text;
  update public.agency_records set payload = payload || jsonb_build_object('role', 'user', 'status', 'active', 'full_name', 'Test Manager', 'job_title', 'Team lead', 'monthly_salary', 90000, 'sample_group', 'A')
    where entity = 'User' and record_id = manager_id::text;
  update public.agency_records set payload = payload || jsonb_build_object('role', 'user', 'status', 'active', 'full_name', 'Test Staff One', 'job_title', 'Designer', 'monthly_salary', 45000, 'reporting_manager_id', manager_id::text, 'sample_group', 'A')
    where entity = 'User' and record_id = staff1_id::text;
  update public.agency_records set payload = payload || jsonb_build_object('role', 'user', 'status', 'active', 'full_name', 'Test Staff Two', 'job_title', 'Developer', 'monthly_salary', 55000, 'reporting_manager_id', manager_id::text, 'sample_group', 'A')
    where entity = 'User' and record_id = staff2_id::text;


  -- Services.
  perform pg_temp.rec('Service', 'sample-a-service-1', '{"name":"Social media month","category":"social_media","pricing_type":"fixed","default_amount":25000,"is_active":true,"sample_group":"A"}', admin_id);
  perform pg_temp.rec('Service', 'sample-a-service-2', '{"name":"Design hour","category":"design","pricing_type":"hourly","default_amount":1500,"is_active":true,"sample_group":"A"}', admin_id);
  perform pg_temp.rec('Service', 'sample-b-service-1', '{"name":"Website build","category":"development","pricing_type":"fixed","default_amount":80000,"is_active":true,"sample_group":"B"}', admin_id);

  -- Projects.
  perform pg_temp.rec('Project', 'sample-a-project-1', jsonb_build_object('name', 'North Star menu refresh', 'client_id', 'sample-a-client-1', 'status', 'active', 'budget', 60000, 'currency', 'INR', 'start_date', today - 20, 'sample_group', 'A'), admin_id);
  perform pg_temp.rec('Project', 'sample-a-project-2', jsonb_build_object('name', 'Green Leaf launch posts', 'client_id', 'sample-a-client-2', 'status', 'active', 'budget', 40000, 'currency', 'INR', 'start_date', today - 10, 'sample_group', 'A'), admin_id);
  perform pg_temp.rec('Project', 'sample-b-project-1', jsonb_build_object('name', 'Blue Lotus website', 'client_id', 'sample-b-client-1', 'status', 'active', 'budget', 80000, 'currency', 'INR', 'start_date', today - 15, 'sample_group', 'B'), admin_id);
  perform pg_temp.rec('Project', 'sample-b-project-2', jsonb_build_object('name', 'Harbour Fitness reels', 'client_id', 'sample-b-client-2', 'status', 'planning', 'budget', 30000, 'currency', 'INR', 'start_date', today, 'sample_group', 'B'), admin_id);

  -- Tasks: every stage, an overdue one, categories, and a reviewer.
  perform pg_temp.rec('Task', 'sample-a-task-1', jsonb_build_object('title', 'Menu card design', 'status', 'in_progress', 'priority', 'high', 'category', 'Menu', 'client_id', 'sample-a-client-1', 'project_id', 'sample-a-project-1', 'assigned_to', staff1_id::text, 'reviewer_id', manager_id::text, 'deadline', today + 3, 'sample_group', 'A'), admin_id);
  perform pg_temp.rec('Task', 'sample-a-task-2', jsonb_build_object('title', 'Opening poster', 'status', 'review', 'priority', 'medium', 'category', 'Posters', 'client_id', 'sample-a-client-1', 'project_id', 'sample-a-project-1', 'assigned_to', staff1_id::text, 'reviewer_id', manager_id::text, 'deadline', today + 1, 'sample_group', 'A'), admin_id);
  perform pg_temp.rec('Task', 'sample-a-task-3', jsonb_build_object('title', 'Clinic launch carousel', 'status', 'todo', 'priority', 'medium', 'category', 'Designs', 'client_id', 'sample-a-client-2', 'project_id', 'sample-a-project-2', 'assigned_to', staff2_id::text, 'deadline', today - 2, 'sample_group', 'A'), admin_id);
  perform pg_temp.rec('Task', 'sample-a-task-4', jsonb_build_object('title', 'Booking page fix', 'status', 'blocked', 'priority', 'low', 'category', 'Web/Dev', 'client_id', 'sample-a-client-2', 'project_id', 'sample-a-project-2', 'assigned_to', staff2_id::text, 'needs_client', true, 'deadline', today + 7, 'sample_group', 'A'), admin_id);
  perform pg_temp.rec('Task', 'sample-a-task-5', jsonb_build_object('title', 'Logo files handover', 'status', 'done', 'priority', 'low', 'category', 'Designs', 'client_id', 'sample-a-client-3', 'assigned_to', staff1_id::text, 'completed_at', now() - interval '3 days', 'sample_group', 'A'), admin_id);
  perform pg_temp.rec('Task', 'sample-b-task-1', jsonb_build_object('title', 'Homepage layout', 'status', 'in_progress', 'priority', 'high', 'category', 'Web/Dev', 'client_id', 'sample-b-client-1', 'project_id', 'sample-b-project-1', 'assigned_to', staff2_id::text, 'reviewer_id', manager_id::text, 'deadline', today + 5, 'sample_group', 'B'), admin_id);
  perform pg_temp.rec('Task', 'sample-b-task-2', jsonb_build_object('title', 'Gallery photos', 'status', 'review', 'priority', 'medium', 'category', 'Designs', 'client_id', 'sample-b-client-1', 'project_id', 'sample-b-project-1', 'assigned_to', staff1_id::text, 'reviewer_id', manager_id::text, 'deadline', today + 2, 'sample_group', 'B'), admin_id);
  perform pg_temp.rec('Task', 'sample-b-task-3', jsonb_build_object('title', 'Reel script', 'status', 'todo', 'priority', 'medium', 'category', 'Video', 'client_id', 'sample-b-client-2', 'project_id', 'sample-b-project-2', 'assigned_to', staff1_id::text, 'deadline', today - 1, 'sample_group', 'B'), admin_id);
  perform pg_temp.rec('Task', 'sample-b-task-4', jsonb_build_object('title', 'Ad set for January', 'status', 'done', 'priority', 'low', 'category', 'Ads', 'client_id', 'sample-b-client-2', 'assigned_to', staff2_id::text, 'completed_at', now() - interval '1 day', 'sample_group', 'B'), admin_id);

  -- Time entries (finished, no overlaps).
  perform pg_temp.rec('TimeLog', 'sample-a-time-1', jsonb_build_object('task_id', 'sample-a-task-1', 'user_id', staff1_id::text, 'date', today - 1, 'start_time', (today - 1) + time '10:00', 'end_time', (today - 1) + time '12:30', 'duration_minutes', 150, 'is_billable', true, 'sample_group', 'A'), staff1_id);
  perform pg_temp.rec('TimeLog', 'sample-a-time-2', jsonb_build_object('task_id', 'sample-a-task-2', 'user_id', staff1_id::text, 'date', today - 1, 'start_time', (today - 1) + time '13:30', 'end_time', (today - 1) + time '15:00', 'duration_minutes', 90, 'is_billable', true, 'sample_group', 'A'), staff1_id);
  perform pg_temp.rec('TimeLog', 'sample-a-time-3', jsonb_build_object('task_id', 'sample-a-task-3', 'user_id', staff2_id::text, 'date', today - 2, 'start_time', (today - 2) + time '09:30', 'end_time', (today - 2) + time '11:00', 'duration_minutes', 90, 'is_billable', false, 'sample_group', 'A'), staff2_id);
  perform pg_temp.rec('TimeLog', 'sample-b-time-1', jsonb_build_object('task_id', 'sample-b-task-1', 'user_id', staff2_id::text, 'date', today - 1, 'start_time', (today - 1) + time '10:00', 'end_time', (today - 1) + time '13:00', 'duration_minutes', 180, 'is_billable', true, 'sample_group', 'B'), staff2_id);
  perform pg_temp.rec('TimeLog', 'sample-b-time-2', jsonb_build_object('task_id', 'sample-b-task-2', 'user_id', staff1_id::text, 'date', today - 2, 'start_time', (today - 2) + time '14:00', 'end_time', (today - 2) + time '16:00', 'duration_minutes', 120, 'is_billable', true, 'sample_group', 'B'), staff1_id);

  -- Proposals and invoices (numbers distinct for now; per workspace later).
  perform pg_temp.rec('Proposal', 'sample-a-proposal-1', jsonb_build_object('title', 'Menu refresh proposal', 'client_id', 'sample-a-client-1', 'status', 'approved', 'value', 60000, 'proposal_number', 'TEST-P-A-001', 'sample_group', 'A'), admin_id);
  perform pg_temp.rec('Proposal', 'sample-b-proposal-1', jsonb_build_object('title', 'Website proposal', 'client_id', 'sample-b-client-1', 'status', 'sent', 'value', 80000, 'proposal_number', 'TEST-P-B-001', 'sample_group', 'B'), admin_id);
  perform pg_temp.rec('Invoice', 'sample-a-invoice-1', jsonb_build_object('invoice_number', 'TEST/A/001', 'client_id', 'sample-a-client-1', 'project_id', 'sample-a-project-1', 'status', 'sent', 'total_amount', 30000, 'currency', 'INR', 'issue_date', today - 5, 'due_date', today + 10, 'sample_group', 'A'), admin_id);
  perform pg_temp.rec('Invoice', 'sample-a-invoice-2', jsonb_build_object('invoice_number', 'TEST/A/002', 'client_id', 'sample-a-client-2', 'status', 'draft', 'total_amount', 20000, 'currency', 'INR', 'issue_date', today, 'due_date', today + 15, 'sample_group', 'A'), admin_id);
  perform pg_temp.rec('Invoice', 'sample-b-invoice-1', jsonb_build_object('invoice_number', 'TEST/B/001', 'client_id', 'sample-b-client-1', 'project_id', 'sample-b-project-1', 'status', 'sent', 'total_amount', 40000, 'currency', 'INR', 'issue_date', today - 3, 'due_date', today - 1, 'sample_group', 'B'), admin_id);
  perform pg_temp.rec('Invoice', 'sample-b-invoice-2', jsonb_build_object('invoice_number', 'TEST/B/002', 'client_id', 'sample-b-client-2', 'status', 'draft', 'total_amount', 15000, 'currency', 'INR', 'issue_date', today, 'due_date', today + 15, 'sample_group', 'B'), admin_id);

  -- Money in and out.
  perform pg_temp.rec('Income', 'sample-a-income-1', jsonb_build_object('description', 'Advance from North Star Cafe', 'client_id', 'sample-a-client-1', 'amount', 15000, 'currency', 'INR', 'date_received', today - 4, 'sample_group', 'A'), admin_id);
  perform pg_temp.rec('Income', 'sample-b-income-1', jsonb_build_object('description', 'Advance from Blue Lotus', 'client_id', 'sample-b-client-1', 'amount', 20000, 'currency', 'INR', 'date_received', today - 2, 'sample_group', 'B'), admin_id);
  perform pg_temp.rec('Expense', 'sample-a-expense-1', jsonb_build_object('category', 'software', 'description', 'Design software (sample)', 'amount', 4500, 'currency', 'INR', 'date_incurred', today - 6, 'status', 'approved', 'sample_group', 'A'), admin_id);
  perform pg_temp.rec('Expense', 'sample-a-expense-2', jsonb_build_object('category', 'travel', 'description', 'Client visit taxi (sample)', 'amount', 800, 'currency', 'INR', 'date_incurred', today - 3, 'status', 'pending', 'sample_group', 'A'), admin_id);
  perform pg_temp.rec('Expense', 'sample-b-expense-1', jsonb_build_object('category', 'software', 'description', 'Hosting (sample)', 'amount', 2500, 'currency', 'INR', 'date_incurred', today - 5, 'status', 'approved', 'sample_group', 'B'), admin_id);

  -- Leads.
  perform pg_temp.rec('Lead', 'sample-a-lead-1', jsonb_build_object('name', 'Kiran Test', 'company_name', 'Sunrise Bakery', 'email', 'sunrise@example.com', 'stage', 'contacted', 'source', 'referral', 'owner_id', manager_id::text, 'sample_group', 'A'), admin_id);
  perform pg_temp.rec('Lead', 'sample-a-lead-2', jsonb_build_object('name', 'Leela Test', 'company_name', 'Peacock Salon', 'email', 'peacock@example.com', 'stage', 'new', 'source', 'instagram', 'owner_id', staff1_id::text, 'sample_group', 'A'), admin_id);
  perform pg_temp.rec('Lead', 'sample-b-lead-1', jsonb_build_object('name', 'Arjun Test', 'company_name', 'Monsoon Travels', 'email', 'monsoon@example.com', 'stage', 'meeting', 'source', 'google', 'owner_id', manager_id::text, 'sample_group', 'B'), admin_id);

  -- Social posts.
  perform pg_temp.rec('SocialPost', 'sample-a-post-1', jsonb_build_object('title', 'New menu teaser', 'client_id', 'sample-a-client-1', 'platform', 'instagram_post', 'publish_date', today + 4, 'status', 'draft', 'workflow_stage', 'planned', 'caption', 'Sample caption', 'assigned_to', staff1_id::text, 'sample_group', 'A'), admin_id);
  perform pg_temp.rec('SocialPost', 'sample-a-post-2', jsonb_build_object('title', 'Clinic opening day', 'client_id', 'sample-a-client-2', 'platform', 'facebook', 'publish_date', today + 8, 'status', 'draft', 'workflow_stage', 'writing', 'caption', 'Sample caption', 'assigned_to', staff2_id::text, 'sample_group', 'A'), admin_id);
  perform pg_temp.rec('SocialPost', 'sample-b-post-1', jsonb_build_object('title', 'Before and after', 'client_id', 'sample-b-client-1', 'platform', 'instagram_reel', 'publish_date', today + 6, 'status', 'draft', 'workflow_stage', 'design', 'caption', 'Sample caption', 'assigned_to', staff1_id::text, 'sample_group', 'B'), admin_id);
  perform pg_temp.rec('SocialPost', 'sample-b-post-2', jsonb_build_object('title', 'Workout of the week', 'client_id', 'sample-b-client-2', 'platform', 'instagram_post', 'publish_date', today + 9, 'status', 'draft', 'workflow_stage', 'planned', 'caption', 'Sample caption', 'assigned_to', staff2_id::text, 'sample_group', 'B'), admin_id);

  perform set_config('request.jwt.claims', '', true);
  update test_copy.marker set sample_loaded_at = now();
end
$sample$;

commit;

select 'Sample data loaded: ' || count(*) || ' records. Next: run check.sql.' as result
from public.agency_records where payload ? 'sample_group';
