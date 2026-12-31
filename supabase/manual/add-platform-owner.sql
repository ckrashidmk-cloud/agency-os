-- Add one platform owner (workspaces plan, rule 6). Run by hand in the SQL Editor, once,
-- after 20270121000000_workspaces.sql. Not a migration: no email address is kept in the
-- code, so type yours on the line marked below before running it, and do not commit it.
--
-- The person must already have a login (signed in at least once). Being a platform owner
-- gives nothing inside any agency, and nothing in the app uses it yet (step 13).
-- Running it twice changes nothing.

do $add_owner$
declare
  owner_email text := 'TYPE-YOUR-EMAIL-HERE';  -- <- your login email, between the quotes
  owner_id uuid;
begin
  if owner_email = 'TYPE-YOUR-EMAIL-HERE' or position('@' in owner_email) = 0 then
    raise exception 'STOPPED: type your login email on the owner_email line first. Nothing was changed.';
  end if;
  if to_regclass('public.platform_owners') is null then
    raise exception 'STOPPED: run the migration 20270121000000_workspaces.sql first. Nothing was changed.';
  end if;

  select u.id into owner_id from auth.users u where lower(u.email) = lower(btrim(owner_email));
  if owner_id is null then
    raise exception 'STOPPED: no login has that email. Sign in to the app once first. Nothing was changed.';
  end if;

  insert into public.platform_owners (user_id, note)
  values (owner_id, 'Added by hand with supabase/manual/add-platform-owner.sql')
  on conflict (user_id) do nothing;

  if found then
    insert into public.platform_audit (actor_id, action, details)
    values (owner_id, 'platform_owner_added', jsonb_build_object('how', 'supabase/manual/add-platform-owner.sql'));
  end if;
end
$add_owner$;

-- Should list one row per platform owner.
select o.user_id, u.email, o.added_at from public.platform_owners o join auth.users u on u.id = o.user_id;
