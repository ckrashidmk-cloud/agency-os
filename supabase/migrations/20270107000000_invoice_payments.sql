-- Payments on invoices.
--
-- A payment is an Income record linked by payload.invoice_id: payload.amount is
-- the cash received (in the invoice's currency) and payload.tds_amount any TDS the
-- client deducted. Both reduce the balance, which is what the invoice asks for
-- (balance_due, or total_amount on older invoices) less its payments.
--
-- 1. enforce_invoice_payment: before a linked Income record is saved, lock the
--    invoice's row and refuse a payment that would take the payments past what is
--    owed, or that is for a draft, proforma, template or cancelled invoice. The
--    lock makes two people recording a payment at the same moment wait for each
--    other, so the second sees the first and cannot overpay.
-- 2. sync_invoice_payment_status: after a payment is added, changed or deleted,
--    the invoice's stored status becomes paid when nothing is owed (paid_date is
--    the last payment's date), and goes back to sent if a payment is removed.
--    Invoices marked paid before payments existed (no paid_by_payments) are left alone.
-- 3. next_receipt_number(prefix, payment_date): receipt numbers like
--    RCT/2026-27/0001, from the locked counter, never repeated; the Stripe webhook
--    (service role) may take one too.
-- 4. The sent-invoice lock now also covers the payment schedule.
--
-- Income records stay admin-only through the existing agency_records rules.

create or replace function public.invoice_payment_total(target text, skip_record text default null)
returns numeric
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(sum(coalesce((payload ->> 'amount')::numeric, 0) + coalesce((payload ->> 'tds_amount')::numeric, 0)), 0)
  from public.agency_records
  where entity = 'Income'
    and payload ->> 'invoice_id' = target
    and (skip_record is null or record_id <> skip_record);
$$;

revoke all on function public.invoice_payment_total(text, text) from public, anon;

create or replace function public.enforce_invoice_payment()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  target text := nullif(new.payload ->> 'invoice_id', '');
  invoice jsonb;
  amount numeric := coalesce((new.payload ->> 'amount')::numeric, 0);
  tds numeric := coalesce((new.payload ->> 'tds_amount')::numeric, 0);
  payable numeric;
  others numeric;
  before_change numeric := 0;
  over numeric;
begin
  if new.entity <> 'Income' or target is null then
    return new;
  end if;
  if amount < 0 or tds < 0 then
    raise exception 'A payment and its TDS cannot be negative.' using errcode = '22023';
  end if;

  -- Wait for anyone else saving a payment on this invoice.
  select payload into invoice
  from public.agency_records
  where entity = 'Invoice' and record_id = target
  for update;
  if invoice is null then
    raise exception 'The invoice for this payment was not found.' using errcode = '23503';
  end if;
  if coalesce(invoice ->> 'is_template', 'false') = 'true' or invoice ->> 'invoice_type' = 'proforma' then
    raise exception 'Payments are recorded on invoices, not on proformas or templates.' using errcode = '22023';
  end if;
  if coalesce(nullif(invoice ->> 'status', ''), 'draft') in ('draft', 'cancelled') then
    raise exception 'Payments can be recorded only on sent invoices.' using errcode = '22023';
  end if;

  payable := coalesce((invoice ->> 'balance_due')::numeric, (invoice ->> 'total_amount')::numeric, 0);
  others := public.invoice_payment_total(target, new.record_id);
  if tg_op = 'UPDATE' and old.payload ->> 'invoice_id' = target then
    before_change := coalesce((old.payload ->> 'amount')::numeric, 0) + coalesce((old.payload ->> 'tds_amount')::numeric, 0);
  end if;
  over := others + amount + tds - payable;
  -- Refuse only an increase, so an older invoice already over its total can still be tidied.
  if over > 0.005 and amount + tds > before_change then
    raise exception 'This payment is % more than the balance of %. Nothing was saved.',
      to_char(over, 'FM999999999990.00'), to_char(greatest(payable - others, 0), 'FM999999999990.00')
      using errcode = '23514';
  end if;
  return new;
end;
$$;

drop trigger if exists agency_records_enforce_invoice_payment on public.agency_records;
create trigger agency_records_enforce_invoice_payment
  before insert or update on public.agency_records
  for each row
  when (new.entity = 'Income')
  execute function public.enforce_invoice_payment();

create or replace function public.sync_invoice_paid_status(target text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  invoice jsonb;
  status text;
  payable numeric;
  received numeric;
  last_date text;
begin
  if target is null then
    return;
  end if;
  select payload into invoice
  from public.agency_records
  where entity = 'Invoice' and record_id = target
  for update;
  if invoice is null or coalesce(invoice ->> 'is_template', 'false') = 'true' or invoice ->> 'invoice_type' = 'proforma' then
    return;
  end if;
  status := coalesce(nullif(invoice ->> 'status', ''), 'draft');
  if status in ('draft', 'cancelled') then
    return;
  end if;
  payable := coalesce((invoice ->> 'balance_due')::numeric, (invoice ->> 'total_amount')::numeric, 0);
  received := public.invoice_payment_total(target);
  select max(payload ->> 'date_received') into last_date
  from public.agency_records
  where entity = 'Income' and payload ->> 'invoice_id' = target;

  if payable > 0 and received >= payable - 0.005 then
    if status <> 'paid' then
      update public.agency_records
      set payload = payload || jsonb_build_object('status', 'paid', 'paid_date', last_date, 'paid_by_payments', true),
          updated_at = now()
      where entity = 'Invoice' and record_id = target;
    end if;
  elsif status = 'paid' and coalesce(invoice ->> 'paid_by_payments', 'false') = 'true' then
    update public.agency_records
    set payload = (payload - 'paid_by_payments') || jsonb_build_object('status', 'sent', 'paid_date', null),
        updated_at = now()
    where entity = 'Invoice' and record_id = target;
  end if;
end;
$$;

revoke all on function public.sync_invoice_paid_status(text) from public, anon, authenticated;

create or replace function public.sync_invoice_payment_status()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op in ('UPDATE', 'DELETE') and old.entity = 'Income' then
    perform public.sync_invoice_paid_status(nullif(old.payload ->> 'invoice_id', ''));
  end if;
  if tg_op in ('INSERT', 'UPDATE') and new.entity = 'Income'
    and nullif(new.payload ->> 'invoice_id', '') is distinct from (case when tg_op = 'UPDATE' then nullif(old.payload ->> 'invoice_id', '') end) then
    perform public.sync_invoice_paid_status(nullif(new.payload ->> 'invoice_id', ''));
  end if;
  return null;
end;
$$;

drop trigger if exists agency_records_sync_invoice_payment_status on public.agency_records;
create trigger agency_records_sync_invoice_payment_status
  after insert or update or delete on public.agency_records
  for each row
  execute function public.sync_invoice_payment_status();

create or replace function public.next_receipt_number(
  prefix text default 'RCT',
  payment_date date default null
)
returns text
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  target_date date := coalesce(payment_date, (now() at time zone 'Asia/Kolkata')::date);
  fy_start integer;
  stem text;
  highest_existing integer;
  next_value integer;
  digits text;
  result text;
begin
  if not (public.is_agency_admin() or coalesce(auth.jwt() ->> 'role', '') = 'service_role') then
    raise exception 'Only an administrator can number receipts.' using errcode = '42501';
  end if;
  if prefix is null or prefix !~ '^[A-Z0-9]{1,3}$' then
    raise exception 'The receipt prefix must be 1 to 3 capital letters or digits.' using errcode = '22023';
  end if;
  if target_date < date '2000-04-01' or target_date > date '2100-03-31' then
    raise exception 'Choose a payment date between 2000 and 2100.' using errcode = '22023';
  end if;

  fy_start := case when extract(month from target_date) >= 4
    then extract(year from target_date)::integer
    else extract(year from target_date)::integer - 1 end;
  stem := prefix || '/' || fy_start::text || '-' || lpad(((fy_start + 1) % 100)::text, 2, '0') || '/';

  select coalesce(max(substring(payload ->> 'receipt_number' from '^[A-Z0-9]{1,3}/[0-9]{4}-[0-9]{2}/([0-9]+)$')::integer), 0)
  into highest_existing
  from public.agency_records
  where entity = 'Income'
    and left(payload ->> 'receipt_number', length(stem)) = stem;

  insert into public.agency_number_sequences as seq (kind, year, last_value)
  values ('receipt:' || prefix, fy_start, highest_existing + 1)
  on conflict (kind, year) do update
    set last_value = greatest(seq.last_value, highest_existing) + 1,
        updated_at = now()
  returning last_value into next_value;

  digits := case when length(next_value::text) < 4 then lpad(next_value::text, 4, '0') else next_value::text end;
  result := stem || digits;
  if length(result) > 16 then
    raise exception 'Receipt numbers can have at most 16 characters, and % is longer. Use a shorter prefix in Settings.', result
      using errcode = '22023';
  end if;
  return result;
end;
$$;

revoke all on function public.next_receipt_number(text, date) from public, anon;
grant execute on function public.next_receipt_number(text, date) to authenticated, service_role;

create unique index if not exists agency_records_unique_receipt_number
  on public.agency_records ((payload ->> 'receipt_number'))
  where entity = 'Income'
    and (payload ->> 'receipt_number') ~ '^[A-Z0-9]{1,3}/[0-9]{4}-[0-9]{2}/[0-9]+$';

-- The sent-invoice lock, as in 20270106000000_invoice_numbers.sql, now with the payment schedule.
create or replace function public.enforce_invoice_lock()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  locked_keys text[] := array[
    'invoice_number', 'invoice_type', 'client_id', 'client_snapshot', 'items', 'currency', 'issue_date',
    'discount_percent', 'tax_enabled', 'tax_type', 'tax_rate', 'place_of_supply', 'client_tax_id', 'seller_tax_id',
    'subtotal', 'discount_amount', 'taxable_amount', 'taxes', 'tax_amount', 'total_amount',
    'advance_paid', 'balance_due', 'is_template', 'payment_schedule'
  ];
  key text;
  old_status text := coalesce(nullif(old.payload ->> 'status', ''), 'draft');
begin
  if old.entity <> 'Invoice' or new.entity <> 'Invoice' then
    return new;
  end if;
  if old_status = 'draft' or coalesce(old.payload ->> 'is_template', 'false') = 'true' then
    return new;
  end if;
  if coalesce(nullif(new.payload ->> 'status', ''), 'draft') = 'draft' then
    raise exception 'A sent invoice cannot go back to draft. Create a revised copy instead.' using errcode = '42501';
  end if;
  foreach key in array locked_keys loop
    if coalesce(old.payload -> key, 'null'::jsonb) is distinct from coalesce(new.payload -> key, 'null'::jsonb) then
      raise exception 'This invoice has been sent, so its % cannot be changed. Create a revised copy or cancel it.', replace(key, '_', ' ')
        using errcode = '42501';
    end if;
  end loop;
  return new;
end;
$$;
