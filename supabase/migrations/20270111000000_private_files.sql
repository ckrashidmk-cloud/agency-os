-- Private file storage, step 1 of 4.
--
-- Today every upload sits in the public `agency-assets` bucket: anyone with a
-- link can open it. This migration adds the new buckets and their rules. It
-- closes nothing and changes no file or record, so every existing link keeps
-- working. The later steps are: copy the old files (the admin tool in
-- Settings > Advanced > Files), check them, and only then close public access
-- to `agency-assets` in a separate migration. No original is ever deleted.
--
--   * agency-branding (public): the workspace logo, collapsed logo, favicon and
--     login background only. They load before sign-in, so anyone can view
--     them. Only admins can upload, replace or remove them.
--   * agency-files (private): every other file. A file lives under the record it
--     belongs to:  <record type>/<record id>/<uploader id>/<file>
--     Account photos:  account/<user id>/<user id>/<file>
--     Files open only through short-lived signed links, and only for:
--       - admins: every file;
--       - staff: files of records they can read. public.can_read_record() asks
--         agency_records under the caller's own access rules, so this follows
--         the same rules as tasks, posts and clients without copying them;
--       - the uploader: their own file, also before its record is saved;
--       - customers: post media shown in a PortalPost of their own client
--         (agency_records only shows them their own client's PortalPosts), and
--         their own account photo;
--       - account photos: their owner and active staff;
--       - signed-out visitors: nothing.
--     Uploads: active staff, into their own uploader folder, for a record type
--     listed below that they can read or that does not exist yet (a new record
--     whose id the app chose before saving). Account photos: the owner, or an
--     admin (the copy tool moves old ones).
--     Delete: admins, or the uploader. Nobody can overwrite a file.
--   * agency-assets (old, still public): admins may now read it through the API,
--     which the copy tool needs. Nothing else changes.
--   * user_account_profiles.avatar_url may now hold a private reference
--     (storage:agency-files/account/<own id>/...), and
--     admin_set_account_photo() lets the copy tool move an old account photo.
--
-- Safe to run more than once. Requires 20270110000000_payroll.sql.

-- ---------------------------------------------------------------------------
-- Buckets
-- ---------------------------------------------------------------------------

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('agency-branding', 'agency-branding', true, 5242880,
        array['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml', 'image/x-icon', 'image/vnd.microsoft.icon', 'image/gif'])
on conflict (id) do update
  set public = true, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

insert into storage.buckets (id, name, public)
values ('agency-files', 'agency-files', false)
on conflict (id) do update set public = false;

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

-- Can the caller read this record? Runs with the caller's own rights (security
-- invoker), so the records table's row rules decide.
create or replace function public.can_read_record(record_entity text, target_record_id text)
returns boolean
language sql
stable
security invoker
set search_path = public
as $$
  select exists (
    select 1 from public.agency_records
    where entity = record_entity and record_id = target_record_id
  );
$$;

-- Does the record exist at all? Needed for uploads to a record that is not
-- saved yet; it sees past the row rules and returns only true or false.
create or replace function public.agency_record_exists(record_entity text, target_record_id text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.agency_records
    where entity = record_entity and record_id = target_record_id
  );
$$;

-- Is this private file shown as media in a PortalPost the caller can read?
-- Security invoker: customers only see their own client's PortalPosts.
create or replace function public.portal_media_visible(object_name text)
returns boolean
language sql
stable
security invoker
set search_path = public
as $$
  select exists (
    select 1
    from public.agency_records post
    cross join lateral jsonb_array_elements(
      case when jsonb_typeof(post.payload -> 'media') = 'array' then post.payload -> 'media' else '[]'::jsonb end
    ) media
    where post.entity = 'PortalPost'
      and media ->> 'url' = 'storage:agency-files/' || object_name
  );
$$;

-- Record types whose files go in agency-files.
create or replace function public.private_file_entity(record_entity text)
returns boolean
language sql
immutable
set search_path = public
as $$
  select record_entity in ('Task', 'MediaAsset', 'Client', 'User', 'Expense');
$$;

revoke all on function public.can_read_record(text, text) from public, anon;
revoke all on function public.agency_record_exists(text, text) from public, anon;
revoke all on function public.portal_media_visible(text) from public, anon;
revoke all on function public.private_file_entity(text) from public, anon;
grant execute on function public.can_read_record(text, text) to authenticated;
grant execute on function public.agency_record_exists(text, text) to authenticated;
grant execute on function public.portal_media_visible(text) to authenticated;
grant execute on function public.private_file_entity(text) to authenticated;

-- ---------------------------------------------------------------------------
-- agency-files (private)
-- ---------------------------------------------------------------------------

drop policy if exists agency_files_read on storage.objects;
create policy agency_files_read
  on storage.objects for select to authenticated
  using (
    bucket_id = 'agency-files'
    and (
      public.is_agency_admin()
      or (
        public.is_active_agency_staff()
        and (
          (storage.foldername(name))[3] = auth.uid()::text
          or (storage.foldername(name))[1] = 'account'
          or (
            public.private_file_entity((storage.foldername(name))[1])
            and public.can_read_record((storage.foldername(name))[1], (storage.foldername(name))[2])
          )
        )
      )
      or (
        public.is_active_agency_customer()
        and (
          (
            (storage.foldername(name))[1] = 'account'
            and (storage.foldername(name))[2] = auth.uid()::text
          )
          or (
            (storage.foldername(name))[1] = 'MediaAsset'
            and public.portal_media_visible(name)
          )
        )
      )
    )
  );

drop policy if exists agency_files_upload on storage.objects;
create policy agency_files_upload
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'agency-files'
    and (storage.foldername(name))[3] = auth.uid()::text
    and (
      (
        (storage.foldername(name))[1] = 'account'
        and (
          (
            (storage.foldername(name))[2] = auth.uid()::text
            and (public.is_active_agency_staff() or public.is_active_agency_customer())
          )
          -- The copy tool moves old account photos into each person's folder.
          or public.is_agency_admin()
        )
      )
      or (
        public.is_active_agency_staff()
        and public.private_file_entity((storage.foldername(name))[1])
        and (
          public.is_agency_admin()
          or public.can_read_record((storage.foldername(name))[1], (storage.foldername(name))[2])
          or not public.agency_record_exists((storage.foldername(name))[1], (storage.foldername(name))[2])
        )
      )
    )
  );

drop policy if exists agency_files_delete on storage.objects;
create policy agency_files_delete
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'agency-files'
    and (
      public.is_agency_admin()
      or (
        (storage.foldername(name))[3] = auth.uid()::text
        and (public.is_active_agency_staff() or public.is_active_agency_customer())
      )
    )
  );
-- No update policy: files are never overwritten (uploads use upsert = false).

-- ---------------------------------------------------------------------------
-- agency-branding (public to view, admins to change)
-- ---------------------------------------------------------------------------

drop policy if exists agency_branding_admin_read on storage.objects;
create policy agency_branding_admin_read
  on storage.objects for select to authenticated
  using (bucket_id = 'agency-branding' and public.is_agency_admin());

drop policy if exists agency_branding_admin_upload on storage.objects;
create policy agency_branding_admin_upload
  on storage.objects for insert to authenticated
  with check (bucket_id = 'agency-branding' and public.is_agency_admin());

drop policy if exists agency_branding_admin_delete on storage.objects;
create policy agency_branding_admin_delete
  on storage.objects for delete to authenticated
  using (bucket_id = 'agency-branding' and public.is_agency_admin());

-- ---------------------------------------------------------------------------
-- agency-assets (old): admins may read it through the API, for the copy tool.
-- ---------------------------------------------------------------------------

drop policy if exists agency_assets_admin_read on storage.objects;
create policy agency_assets_admin_read
  on storage.objects for select to authenticated
  using (bucket_id = 'agency-assets' and public.is_agency_admin());

-- ---------------------------------------------------------------------------
-- Account photos: allow a private reference to the owner's own folder.
-- ---------------------------------------------------------------------------

alter table public.user_account_profiles
  drop constraint if exists user_account_profiles_avatar_url_format;
alter table public.user_account_profiles
  add constraint user_account_profiles_avatar_url_format
  check (
    avatar_url is null
    or (
      char_length(avatar_url) <= 2048
      and (
        avatar_url ~ '^https://'
        or avatar_url like 'storage:agency-files/account/' || user_id::text || '/%'
      )
    )
  );

-- The copy tool moves an old account photo. Admins only, and only to that
-- person's own private folder.
create or replace function public.admin_set_account_photo(target_user_id uuid, photo_reference text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_agency_admin() then
    raise exception 'Only an administrator can move account photos.' using errcode = '42501';
  end if;
  if photo_reference is null
     or photo_reference not like 'storage:agency-files/account/' || target_user_id::text || '/%' then
    raise exception 'The photo must be in that person''s own private folder.' using errcode = '22023';
  end if;
  update public.user_account_profiles
  set avatar_url = photo_reference
  where user_id = target_user_id;
end;
$$;

revoke all on function public.admin_set_account_photo(uuid, text) from public, anon;
grant execute on function public.admin_set_account_photo(uuid, text) to authenticated;
