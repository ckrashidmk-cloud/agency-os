// The posts, branding and invoiced time migration, read as text.
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { REQUIRED_SCHEMA, requiredSchemaItems, MAX_SCHEMA_ITEMS } from "./schemaCheck";

const NAME = "20270115000000_posts_branding_invoiced_time.sql";
const dir = resolve(__dirname, "../../supabase/migrations");
const read = (name) => readFileSync(resolve(dir, name), "utf8");
const strip = (sql) => sql.replace(/--.*$/gm, "").replace(/\s+/g, " ").trim();
const fn = (sql, name) => {
  const start = sql.indexOf(`create or replace function public.${name}(`);
  return sql.slice(start, sql.indexOf("$$;", sql.indexOf("$$", start) + 2) + 3);
};

describe("posts, branding and invoiced time migration", () => {
  const sql = read(NAME);
  const code = strip(sql);

  it("changes no access rules", () => {
    expect(code).not.toMatch(/create policy|drop policy|alter policy/i);
    // A later migration may restate the agency_records rules only by keeping every
    // line (20270117000000 does; clientRequestsMigration.test.js checks it), or, for
    // 20270119000000, every line but the Task branch (taskApproval.test.js checks it).
    const later = readdirSync(dir).filter((name) => name.endsWith(".sql") && name > NAME && !["20270117000000_client_requests.sql", "20270119000000_task_approval.sql"].includes(name));
    for (const name of later) expect(read(name)).not.toMatch(/(create|drop|alter) policy (if exists )?agency_records_/i);
  });

  it("restates the post approval rules without losing anything", () => {
    const before = strip(fn(read("20261230000000_client_decision_lifecycle.sql"), "enforce_social_post_approval_rules"));
    let now = strip(fn(sql, "enforce_social_post_approval_rules"));
    // Take out the two new blocks: what is left must be the earlier function.
    now = now.replace(/ if new\.entity = 'SocialPost' and new_stage = 'client_approval'.*?using errcode = '23514'; end if;/, "");
    now = now.replace(/ if public\.social_post_field\(new\.payload, 'no_media_needed'\).*?using errcode = '42501'; end if;/, "");
    expect(now).toBe(before);
  });

  it("restates the portal response without losing anything, and refuses approving a post that is not ready", () => {
    const before = strip(fn(read("20261228100000_portal_posts.sql"), "respond_to_portal_post"));
    const now = strip(fn(sql, "respond_to_portal_post"));
    const added = / if approve and not public\.social_post_ready\(target_post_id, post_payload\) then raise exception 'This post is still being prepared\.' using errcode = 'P0422'; end if;/;
    expect(now).toMatch(added);
    expect(now.replace(added, "")).toBe(before);
  });

  it("portal branding gives active customers the name, logo and colours only", () => {
    const body = strip(fn(sql, "portal_branding"));
    expect(body).toContain("public.is_active_agency_customer()");
    expect(body).toContain("security definer");
    const keys = [...body.matchAll(/'([a-z_]+)', coalesce\(settings ->> '\1'/g)].map((match) => match[1]);
    expect(keys.sort()).toEqual(["accent_hex", "logo_url", "primary_hex", "secondary_hex", "workspace_name"]);
    expect(body).not.toMatch(/bank|gstin|tax_id|email|phone|upi|address/i);
    expect(code).toContain("revoke all on function public.portal_branding() from public, anon;");
  });

  it("only admins link time to invoices; cancelling releases or moves it; every update gets a new change time", () => {
    const rules = strip(fn(sql, "enforce_time_log_invoice_rules"));
    expect(rules).toContain("public.is_agency_admin()");
    expect(rules).toContain("'This time is on an invoice. Ask an administrator to change it.'");
    const release = strip(fn(sql, "release_invoiced_time"));
    expect(release).toContain("replaced_by_invoice_id");
    expect(release).toContain("payload - 'invoice_id'");
    expect(strip(fn(sql, "touch_agency_record"))).toContain("new.updated_at := clock_timestamp();");
    expect(code).toMatch(/create trigger agency_records_touch_updated_at before update on public\.agency_records/);
  });

  it("lists posts already waiting without being ready, and changes none of them", () => {
    const listing = strip(sql.slice(sql.indexOf("do $$"), sql.indexOf("\n$$;", sql.indexOf("do $$")) + 4));
    expect(listing).toMatch(/raise notice/i);
    expect(listing).not.toMatch(/\b(update|delete|insert)\b/i);
  });

  it("is in the schema check", () => {
    expect(REQUIRED_SCHEMA[NAME]).toEqual([
      "function:social_post_ready", "function:portal_branding", "function:time_log_is_invoiced",
      "trigger:agency_records_enforce_time_log_invoice_rules", "trigger:agency_records_release_invoiced_time", "trigger:agency_records_touch_updated_at",
    ]);
    expect(requiredSchemaItems().length).toBeLessThanOrEqual(MAX_SCHEMA_ITEMS);
  });
});
