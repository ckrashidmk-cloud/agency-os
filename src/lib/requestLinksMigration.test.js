// The request links migration, read as text: who can read link codes and
// sessions, what the public functions may do, and that customers still cannot
// mark where a request came from.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { REQUIRED_SCHEMA } from "./schemaCheck";

const dir = resolve(__dirname, "../../supabase/migrations");
const read = (name) => readFileSync(resolve(dir, name), "utf8");
const strip = (sql) => sql.replace(/--.*$/gm, "").replace(/\s+/g, " ").trim();
const fnOf = (sql, name) => {
  const start = sql.indexOf(`create or replace function public.${name}(`);
  return strip(sql.slice(start, sql.indexOf("$$;", sql.indexOf("as $$", start)) + 3));
};

const FILE = "20270113000000_request_links.sql";
const sql = read(FILE);
const code = strip(sql);
const PUBLIC_FUNCTIONS = [
  "request_link_client(text)", "request_link_info(text)", "request_link_start(text)",
  "request_link_session_job(uuid, text)", "request_link_file_slot(uuid, text)",
  "request_link_finish(uuid, text, text, text, text, jsonb)", "request_link_take_stale_sessions()",
];

describe("request links migration", () => {
  it("link codes: only admins can read them, and no signed-in or signed-out role can change them", () => {
    expect(code).toContain("alter table public.client_request_links enable row level security;");
    expect(code).toContain("revoke all on public.client_request_links from public, anon, authenticated;");
    expect(code).toContain("grant select on public.client_request_links to authenticated;");
    expect(code).toContain("create policy client_request_links_admin_read on public.client_request_links for select to authenticated using (public.is_agency_admin());");
    expect(code.match(/create policy \w+ on public\.client_request_links/g)).toHaveLength(1);
  });

  it("codes are 64 random characters and never hold the client id", () => {
    expect(code).toContain("code text not null unique check (code ~ '^[0-9a-f]{64}$')");
    expect(fnOf(sql, "new_request_link_code")).toContain("replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')");
    // The code column only ever gets a fresh random code.
    expect(fnOf(sql, "admin_request_link")).toContain("insert into public.client_request_links (client_id, code, created_by) values (target_client_id, public.new_request_link_code(), auth.uid())");
    expect(fnOf(sql, "admin_new_request_link")).toContain("next_code text := public.new_request_link_code();");
    expect(fnOf(sql, "admin_new_request_link")).toContain("values (target_client_id, next_code, auth.uid())");
    expect(code).toContain("revoke all on function public.new_request_link_code() from public, anon, authenticated;");
  });

  it("only admins manage links; Make new link replaces the code, so the old one stops working", () => {
    for (const name of ["admin_request_link", "admin_new_request_link", "admin_set_request_link_enabled"]) {
      expect(fnOf(sql, name)).toContain("if not public.is_agency_admin() then raise exception");
      expect(fnOf(sql, name)).toContain("security definer");
      expect(code).toContain(`revoke all on function public.${name}(`);
    }
    expect(fnOf(sql, "admin_new_request_link")).toContain("on conflict (client_id) do update set code = excluded.code, enabled = true");
    // Only an enabled link with that exact code finds a client.
    expect(fnOf(sql, "request_link_client")).toContain("where link.code = link_code and link.enabled and link_code ~ '^[0-9a-f]{64}$' and exists (");
  });

  it("upload sessions: no policy at all, and no access for anyone signed in or signed out", () => {
    expect(code).toContain("alter table public.request_link_sessions enable row level security;");
    expect(code).toContain("revoke all on public.request_link_sessions from public, anon, authenticated;");
    expect(code).not.toMatch(/create policy \w+ on public\.request_link_sessions/);
  });

  it("the public functions run only for the server function's own key", () => {
    const loop = code.slice(code.indexOf("foreach fn in array array["));
    for (const name of PUBLIC_FUNCTIONS) expect(loop).toContain(`'${name}'`);
    expect(loop).toContain("execute format('revoke all on function public.%s from public, anon, authenticated', fn);");
    expect(loop).toContain("execute format('grant execute on function public.%s to service_role', fn);");
  });

  it("the link can only send: info gives valid, name and logo; nothing returns jobs, prices, files or client details", () => {
    expect(fnOf(sql, "request_link_info")).toContain("returns table (valid boolean, agency_name text, logo_url text)");
    expect(fnOf(sql, "request_link_start")).toContain("returns table (session_id uuid, job_id text, error text)");
    expect(fnOf(sql, "request_link_finish")).toContain("returns text");
    // The info function reads only the workspace settings.
    expect(fnOf(sql, "request_link_info")).not.toMatch(/'(JobRequest|Client|Invoice)'/);
  });

  it("limits: 10 requests an hour, 30 a day, and 20 started uploads an hour and 40 a day per link, counted under a lock; 10 files a request", () => {
    const start = fnOf(sql, "request_link_start");
    expect(start).toContain("pg_advisory_xact_lock(hashtextextended('request-link:' || target_client, 0))");
    expect(start).toContain("if sent_hour >= 10 or sent_day >= 30 or started_hour >= 20 or started_day >= 40 then");
    const finish = fnOf(sql, "request_link_finish");
    expect(finish).toContain("if sent_hour >= 10 or sent_day >= 30 then return 'limit'; end if;");
    expect(finish).toContain("jsonb_array_length(coalesce(files, '[]'::jsonb)) > 10");
    expect(fnOf(sql, "request_link_file_slot")).toContain("and file_count < 10");
  });

  it("started uploads are limited per day too, sent or not: at most 40 a day", () => {
    const start = fnOf(sql, "request_link_start");
    // Counted from every session the link started in the last day, finished or not.
    expect(start).toContain("count(*) filter (where created_at > now() - interval '1 day') into sent_hour, sent_day, started_hour, started_day from public.request_link_sessions where client_id = target_client and created_at > now() - interval '2 days';");
    expect(start).toContain("started_day >= 40");
  });

  it("a link works only while its client still exists", () => {
    expect(fnOf(sql, "request_link_client")).toContain("and exists ( select 1 from public.agency_records client where client.entity = 'Client' and client.record_id = link.client_id );");
    // Every public step finds the client through it, so a deleted client's link gets "not valid".
    for (const name of ["request_link_info", "request_link_start", "request_link_session_job", "request_link_file_slot", "request_link_finish"]) {
      expect(fnOf(sql, name)).toContain("public.request_link_client(link_code)");
    }
  });

  it("clean-up takes at most 20 stale sessions at a time and leaves the rest for the next start", () => {
    const take = fnOf(sql, "request_link_take_stale_sessions");
    expect(take).toContain("delete from public.request_link_sessions where id in ( select id from public.request_link_sessions where finished_at is null and expires_at < now() order by expires_at limit 20 for update skip locked ) returning job_id;");
  });

  it("a session belongs to one client: another link's code cannot use it", () => {
    expect(fnOf(sql, "request_link_file_slot")).toContain("and client_id = target_client");
    expect(fnOf(sql, "request_link_session_job")).toContain("and session.client_id = public.request_link_client(link_code)");
    expect(fnOf(sql, "request_link_finish")).toContain("where id = target_session and client_id = target_client and finished_at is null and expires_at > now()");
  });

  it("the request is submitted for the code's client, marked as from the link, with files only from its own folder", () => {
    const finish = fnOf(sql, "request_link_finish");
    expect(finish).toContain("'client_id', target_client");
    expect(finish).toContain("'status', 'submitted'");
    expect(finish).toContain("'source', 'link'");
    expect(finish).toContain("where coalesce(file ->> 'key', '') not like session.job_id || '/link/%'");
  });

  it("requests may hold source and added_by; the customer path still rebuilds its own fields, so customers cannot set them", () => {
    const before = fnOf(read("20261115000000_customer_portal_release_1.sql"), "prepare_customer_job_request");
    const after = fnOf(sql, "prepare_customer_job_request");
    expect(after).toContain("'project_created_at', 'last_delivery_id', 'delivered_at', 'source', 'added_by' ];");
    // Otherwise unchanged.
    expect(after.replace(", 'source', 'added_by'", "")).toBe(before);
    const customerInsert = after.slice(after.indexOf("if tg_op = 'INSERT' and public.is_active_agency_customer()"), after.indexOf("elsif tg_op = 'UPDATE'"));
    expect(customerInsert).toContain("new.payload := jsonb_build_object(");
    expect(customerInsert).not.toContain("'source'");
  });

  it("is in the startup check", () => {
    expect(REQUIRED_SCHEMA[FILE]).toEqual(expect.arrayContaining([
      "table:client_request_links", "table:request_link_sessions", "function:admin_new_request_link", "function:request_link_finish",
    ]));
  });
});
