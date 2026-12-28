-- Optional manual check of the recurring expense rules (20270114000000_recurring_expenses.sql).
-- Run it in the Supabase SQL editor AFTER that migration. It adds test records
-- inside a transaction and rolls everything back at the end, so nothing is kept.
--
-- 1. Put three real user ids below: an admin, a staff member and a customer.
-- 2. Run it. Each line says PASS or FAIL.

begin;

do $$
declare
  admin_id    uuid := '00000000-0000-0000-0000-000000000000'; -- an admin
  staff_id    uuid := '00000000-0000-0000-0000-000000000000'; -- a staff member (not an admin)
  customer_id uuid := '00000000-0000-0000-0000-000000000000'; -- a customer
  seen int;
  failed boolean;
  as_user text;
  item jsonb := jsonb_build_object('id', 'test-rec-1', 'name', 'Test rent', 'category', 'rent', 'amount', 30000,
    'currency', 'INR', 'amount_type', 'fixed', 'repeat', 'monthly', 'first_due_date', '2027-01-31', 'status', 'active');
begin
  -- Admin: adds an item and pays one due date.
  as_user := json_build_object('sub', admin_id, 'role', 'authenticated')::text;
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', as_user, true);
  insert into public.agency_records (entity, record_id, payload) values ('RecurringExpense', 'test-rec-1', item);
  insert into public.agency_records (entity, record_id, payload) values
    ('Expense', 'recurring-test-rec-1-2027-01-31', jsonb_build_object('id', 'recurring-test-rec-1-2027-01-31', 'category', 'rent', 'amount', 30000,
      'date_incurred', '2027-01-31', 'status', 'paid', 'recurring_expense_id', 'test-rec-1', 'recurring_period', '2027-01-31'));
  select count(*) into seen from public.agency_records where entity = 'RecurringExpense' and record_id = 'test-rec-1';
  raise notice 'Admin adds and reads a recurring expense: %', case when seen = 1 then 'PASS' else 'FAIL' end;

  -- A second payment for the same due date, under another id (like a second tab), is refused.
  failed := false;
  begin
    insert into public.agency_records (entity, record_id, payload) values
      ('Expense', 'test-second-tab', jsonb_build_object('id', 'test-second-tab', 'category', 'rent', 'amount', 30000,
        'date_incurred', '2027-01-31', 'status', 'paid', 'recurring_expense_id', 'test-rec-1', 'recurring_period', '2027-01-31'));
  exception when unique_violation then failed := true;
  end;
  raise notice 'A second Mark paid for the same due date is refused: %', case when failed then 'PASS' else 'FAIL' end;

  -- Linking another expense to the same due date is refused too.
  insert into public.agency_records (entity, record_id, payload) values
    ('Expense', 'test-logged', jsonb_build_object('id', 'test-logged', 'category', 'rent', 'amount', 30000, 'date_incurred', '2027-01-30', 'status', 'paid'));
  failed := false;
  begin
    update public.agency_records set payload = payload || '{"recurring_expense_id": "test-rec-1", "recurring_period": "2027-01-31"}'::jsonb
    where entity = 'Expense' and record_id = 'test-logged';
  exception when unique_violation then failed := true;
  end;
  raise notice 'Linking a second expense to a paid due date is refused: %', case when failed then 'PASS' else 'FAIL' end;

  -- The next due date can be paid.
  failed := false;
  begin
    update public.agency_records set payload = payload || '{"recurring_expense_id": "test-rec-1", "recurring_period": "2027-02-28"}'::jsonb
    where entity = 'Expense' and record_id = 'test-logged';
  exception when others then failed := true;
  end;
  raise notice 'Another due date can be paid: %', case when not failed then 'PASS' else 'FAIL' end;

  -- The Payroll category is refused.
  failed := false;
  begin
    insert into public.agency_records (entity, record_id, payload) values ('RecurringExpense', 'test-rec-payroll', item || '{"id": "test-rec-payroll", "category": "payroll"}'::jsonb);
  exception when check_violation then failed := true;
  end;
  raise notice 'The Payroll category is refused: %', case when failed then 'PASS' else 'FAIL' end;

  -- A salary expense cannot be linked.
  failed := false;
  begin
    insert into public.agency_records (entity, record_id, payload) values
      ('Expense', 'test-salary', jsonb_build_object('id', 'test-salary', 'category', 'payroll', 'amount', 1, 'date_incurred', '2027-03-31',
        'payslip_id', 'payslip-x', 'recurring_expense_id', 'test-rec-1', 'recurring_period', '2027-03-31'));
  exception when check_violation then failed := true;
  end;
  raise notice 'A salary expense cannot be linked: %', case when failed then 'PASS' else 'FAIL' end;
  execute 'reset role';

  -- Staff: see nothing, add nothing, change nothing, delete nothing.
  as_user := json_build_object('sub', staff_id, 'role', 'authenticated')::text;
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', as_user, true);
  select count(*) into seen from public.agency_records where entity = 'RecurringExpense';
  raise notice 'Staff see no recurring expenses: %', case when seen = 0 then 'PASS' else 'FAIL' end;
  failed := false;
  begin
    insert into public.agency_records (entity, record_id, payload) values ('RecurringExpense', 'test-rec-staff', item || '{"id": "test-rec-staff"}'::jsonb);
  exception when insufficient_privilege then failed := true;
  end;
  raise notice 'Staff cannot add one: %', case when failed then 'PASS' else 'FAIL' end;
  update public.agency_records set payload = payload || '{"amount": 1}'::jsonb where entity = 'RecurringExpense' and record_id = 'test-rec-1';
  delete from public.agency_records where entity = 'RecurringExpense' and record_id = 'test-rec-1';
  execute 'reset role';
  select count(*) into seen from public.agency_records where entity = 'RecurringExpense' and record_id = 'test-rec-1' and (payload ->> 'amount')::numeric = 30000;
  raise notice 'Staff cannot change or delete one: %', case when seen = 1 then 'PASS' else 'FAIL' end;

  -- Customer and signed-out visitor: nothing.
  as_user := json_build_object('sub', customer_id, 'role', 'authenticated')::text;
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', as_user, true);
  select count(*) into seen from public.agency_records where entity = 'RecurringExpense';
  raise notice 'Customer sees no recurring expenses: %', case when seen = 0 then 'PASS' else 'FAIL' end;
  failed := false;
  begin
    insert into public.agency_records (entity, record_id, payload) values ('RecurringExpense', 'test-rec-customer', item || '{"id": "test-rec-customer"}'::jsonb);
  exception when insufficient_privilege then failed := true;
  end;
  raise notice 'Customer cannot add one: %', case when failed then 'PASS' else 'FAIL' end;
  execute 'reset role';
  execute 'set local role anon';
  perform set_config('request.jwt.claims', '{"role":"anon"}', true);
  select count(*) into seen from public.agency_records where entity = 'RecurringExpense';
  raise notice 'Signed-out visitor sees no recurring expenses: %', case when seen = 0 then 'PASS' else 'FAIL' end;
  execute 'reset role';
end;
$$;

rollback;
