// The private files migration, read as text: who can open, upload and delete files.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { REQUIRED_SCHEMA } from "./schemaCheck";
import { PRIVATE_FILE_ENTITIES, PRIVATE_FILES_MIGRATION } from "./fileStorage";

const sql = readFileSync(resolve(__dirname, "../../supabase/migrations/20270111000000_private_files.sql"), "utf8");
const strip = (text) => text.replace(/--.*$/gm, "").replace(/\s+/g, " ").trim();
const code = strip(sql);
const policy = (name) => {
  const start = code.indexOf(`create policy ${name} `);
  expect(start).toBeGreaterThan(-1);
  return code.slice(start, code.indexOf("; ", start));
};
const fn = (name) => {
  const start = code.indexOf(`create or replace function public.${name}(`);
  expect(start).toBeGreaterThan(-1);
  return code.slice(start, code.indexOf("$$;", start));
};

describe("private files migration", () => {
  it("buckets: branding is public, agency-files private, and the old bucket is left public (closed later)", () => {
    expect(code).toContain("values ('agency-branding', 'agency-branding', true,");
    expect(code).toContain("values ('agency-files', 'agency-files', false) on conflict (id) do update set public = false;");
    expect(code).not.toMatch(/update storage\.buckets/);
    expect(code).not.toMatch(/delete from storage\.objects/);
    expect(code).not.toMatch(/agency-assets', 'agency-assets', (true|false)/);
  });

  it("admin: reads every private file, uploads anywhere allowed, deletes any; changes branding", () => {
    expect(policy("agency_files_read")).toMatch(/^create policy agency_files_read on storage\.objects for select to authenticated using \( bucket_id = 'agency-files' and \( public\.is_agency_admin\(\) or/);
    expect(policy("agency_files_delete")).toContain("public.is_agency_admin() or");
    for (const name of ["agency_branding_admin_upload", "agency_branding_admin_delete", "agency_branding_admin_read"]) {
      expect(policy(name)).toContain("bucket_id = 'agency-branding' and public.is_agency_admin()");
    }
    expect(policy("agency_assets_admin_read")).toContain("bucket_id = 'agency-assets' and public.is_agency_admin()");
  });

  it("staff: only files of records they can read (the records table's own rules), their own uploads, and account photos", () => {
    const read = policy("agency_files_read");
    expect(read).toContain("public.is_active_agency_staff() and ( (storage.foldername(name))[3] = auth.uid()::text or (storage.foldername(name))[1] = 'account' or ( public.private_file_entity((storage.foldername(name))[1]) and public.can_read_record((storage.foldername(name))[1], (storage.foldername(name))[2]) ) )");
    const canRead = fn("can_read_record");
    expect(canRead).toContain("security invoker");
    expect(canRead).toContain("select exists ( select 1 from public.agency_records where entity = record_entity and record_id = target_record_id )");
    expect(fn("private_file_entity")).toContain(`record_entity in (${PRIVATE_FILE_ENTITIES.map((entity) => `'${entity}'`).join(", ")})`);
  });

  it("staff uploads: own folder only, and only for a record they can read or one not saved yet", () => {
    const upload = policy("agency_files_upload");
    expect(upload).toContain("bucket_id = 'agency-files' and (storage.foldername(name))[3] = auth.uid()::text and");
    expect(upload).toContain("public.is_active_agency_staff() and public.private_file_entity((storage.foldername(name))[1]) and ( public.is_agency_admin() or public.can_read_record((storage.foldername(name))[1], (storage.foldername(name))[2]) or not public.agency_record_exists((storage.foldername(name))[1], (storage.foldername(name))[2]) )");
    expect(fn("agency_record_exists")).toContain("security definer");
    expect(code).not.toMatch(/create policy \w+ on storage\.objects for update/);
  });

  it("customers: only post media in their own client's PortalPosts, and their own account photo; no record uploads", () => {
    const read = policy("agency_files_read");
    expect(read).toContain("public.is_active_agency_customer() and ( ( (storage.foldername(name))[1] = 'account' and (storage.foldername(name))[2] = auth.uid()::text ) or ( (storage.foldername(name))[1] = 'MediaAsset' and public.portal_media_visible(name) ) )");
    const portal = fn("portal_media_visible");
    expect(portal).toContain("security invoker");
    expect(portal).toContain("where post.entity = 'PortalPost' and media ->> 'url' = 'storage:agency-files/' || object_name");
    // Record uploads need active staff; customers may upload only into their own account folder.
    const upload = policy("agency_files_upload");
    expect(upload).toContain("(storage.foldername(name))[2] = auth.uid()::text and (public.is_active_agency_staff() or public.is_active_agency_customer())");
  });

  it("signed-out visitors: no rule lets the anon role in, and the helper functions are not theirs to call", () => {
    for (const statement of code.match(/create policy \w+ on storage\.objects [^;]+/g)) {
      expect(statement).toMatch(/ to authenticated /);
    }
    for (const name of ["can_read_record(text, text)", "agency_record_exists(text, text)", "portal_media_visible(text)", "private_file_entity(text)", "admin_set_account_photo(uuid, text)"]) {
      expect(code).toContain(`revoke all on function public.${name} from public, anon;`);
    }
  });

  it("account photos: may hold the owner's own private reference; only admins move other people's", () => {
    expect(code).toContain("avatar_url like 'storage:agency-files/account/' || user_id::text || '/%'");
    const move = fn("admin_set_account_photo");
    expect(move).toContain("if not public.is_agency_admin() then raise exception");
    expect(move).toContain("photo_reference not like 'storage:agency-files/account/' || target_user_id::text || '/%'");
  });

  it("is in the startup check", () => {
    expect(REQUIRED_SCHEMA[PRIVATE_FILES_MIGRATION]).toEqual([
      "function:can_read_record", "function:agency_record_exists", "function:portal_media_visible", "function:private_file_entity", "function:admin_set_account_photo",
    ]);
  });
});
