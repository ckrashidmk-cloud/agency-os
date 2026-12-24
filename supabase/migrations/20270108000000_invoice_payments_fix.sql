-- Fix for 20270107000000_invoice_payments.sql.
--
-- 1. Saving, editing or deleting an income entry failed for admins with
--    "permission denied for function sync_invoice_paid_status". The trigger
--    function ran as the signed-in user, who may not call that helper. It now runs
--    with the owner's rights. The helper itself stays closed to everyone.
-- 2. invoice_payment_total() answered any signed-in user, so staff or a customer
--    who knew an invoice's id could read how much was paid. It now answers only
--    admins and the server (Stripe).
--
-- Changes no records. Safe to run more than once.
-- Requires 20270107000000_invoice_payments.sql.

alter function public.sync_invoice_payment_status() security definer;
revoke all on function public.sync_invoice_payment_status() from public, anon, authenticated;

create or replace function public.invoice_payment_total(target text, skip_record text default null)
returns numeric
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  -- Server jobs have no signed-in user; signed-out visitors cannot call this at all.
  if auth.uid() is not null and not coalesce(public.is_agency_admin(), false) then
    raise exception 'Only an administrator can read invoice payments.' using errcode = '42501';
  end if;
  return (
    select coalesce(sum(coalesce((payload ->> 'amount')::numeric, 0) + coalesce((payload ->> 'tds_amount')::numeric, 0)), 0)
    from public.agency_records
    where entity = 'Income'
      and payload ->> 'invoice_id' = target
      and (skip_record is null or record_id <> skip_record)
  );
end;
$$;

revoke all on function public.invoice_payment_total(text, text) from public, anon;
grant execute on function public.invoice_payment_total(text, text) to authenticated, service_role;
