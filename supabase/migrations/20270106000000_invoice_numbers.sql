-- Invoice numbers and the sent-invoice lock.
--
-- 1. next_invoice_number(series, prefix, issue_date) gives the next number in
--    the format PREFIX/2026-27/0001: one locked counter per series (invoice or
--    proforma), prefix and financial year (April to March, from the issue date).
--    It uses the counter table from 20270102000000_proposal_numbers.sql. Numbers
--    are never repeated and never longer than 16 characters (the GST limit).
-- 2. A unique index on numbers in that format. Older numbers (such as
--    INV-482913) are not checked, so existing duplicates among them cannot stop
--    this migration, and they keep their numbers.
-- 3. A trigger that, once an invoice has left draft, refuses changes to its
--    number, type, client, items, tax, discount, currency, issue date and totals.
--    Status, paid date, exchange rate, due date, notes and the cancel details
--    can still change, so Mark paid and Stripe payments keep working.
--
-- Invoices stay admin-only through the existing agency_records rules.

create or replace function public.next_invoice_number(
  series text default 'invoice',
  prefix text default 'INV',
  issue_date date default null
)
returns text
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  target_date date := coalesce(issue_date, (now() at time zone 'Asia/Kolkata')::date);
  fy_start integer;
  fy_label text;
  stem text;
  highest_existing integer;
  next_value integer;
  digits text;
  result text;
begin
  if not public.is_agency_admin() then
    raise exception 'Only an administrator can number invoices.' using errcode = '42501';
  end if;
  if series is null or series not in ('invoice', 'proforma') then
    raise exception 'Choose the invoice or proforma series.' using errcode = '22023';
  end if;
  if prefix is null or prefix !~ '^[A-Z0-9]{1,3}$' then
    raise exception 'The number prefix must be 1 to 3 capital letters or digits.' using errcode = '22023';
  end if;
  if target_date < date '2000-04-01' or target_date > date '2100-03-31' then
    raise exception 'Choose an issue date between 2000 and 2100.' using errcode = '22023';
  end if;

  fy_start := case when extract(month from target_date) >= 4
    then extract(year from target_date)::integer
    else extract(year from target_date)::integer - 1 end;
  fy_label := fy_start::text || '-' || lpad(((fy_start + 1) % 100)::text, 2, '0');
  stem := prefix || '/' || fy_label || '/';

  -- Start after any number already used in this series and year.
  select coalesce(max(substring(payload ->> 'invoice_number' from '^[A-Z0-9]{1,3}/[0-9]{4}-[0-9]{2}/([0-9]+)$')::integer), 0)
  into highest_existing
  from public.agency_records
  where entity = 'Invoice'
    and left(payload ->> 'invoice_number', length(stem)) = stem;

  insert into public.agency_number_sequences as seq (kind, year, last_value)
  values ('invoice:' || series || ':' || prefix, fy_start, highest_existing + 1)
  on conflict (kind, year) do update
    set last_value = greatest(seq.last_value, highest_existing) + 1,
        updated_at = now()
  returning last_value into next_value;

  -- At least 4 digits; longer numbers are never cut.
  digits := case when length(next_value::text) < 4 then lpad(next_value::text, 4, '0') else next_value::text end;
  result := stem || digits;
  if length(result) > 16 then
    raise exception 'Invoice numbers can have at most 16 characters, and % is longer. Use a shorter prefix in Settings.', result
      using errcode = '22023';
  end if;
  return result;
end;
$$;

revoke all on function public.next_invoice_number(text, text, date) from public, anon;
grant execute on function public.next_invoice_number(text, text, date) to authenticated;

create unique index if not exists agency_records_unique_invoice_number
  on public.agency_records ((payload ->> 'invoice_number'))
  where entity = 'Invoice'
    and (payload ->> 'invoice_number') ~ '^[A-Z0-9]{1,3}/[0-9]{4}-[0-9]{2}/[0-9]+$';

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
    'advance_paid', 'balance_due', 'is_template'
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
    -- A missing key and a null value count as the same.
    if coalesce(old.payload -> key, 'null'::jsonb) is distinct from coalesce(new.payload -> key, 'null'::jsonb) then
      raise exception 'This invoice has been sent, so its % cannot be changed. Create a revised copy or cancel it.', replace(key, '_', ' ')
        using errcode = '42501';
    end if;
  end loop;
  return new;
end;
$$;

drop trigger if exists agency_records_enforce_invoice_lock on public.agency_records;
create trigger agency_records_enforce_invoice_lock
  before update on public.agency_records
  for each row
  when (old.entity = 'Invoice')
  execute function public.enforce_invoice_lock();
