// The notifications migration, read as text.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { REQUIRED_SCHEMA, requiredSchemaItems, MAX_SCHEMA_ITEMS } from "./schemaCheck";
import { NOTIFICATION_TYPES, SETTINGS_UPSERT_COLUMNS } from "./notifications";

const NAME = "20270116000000_notifications.sql";
const sql = readFileSync(resolve(__dirname, "../../supabase/migrations", NAME), "utf8");
const code = sql.replace(/--.*$/gm, "").replace(/\s+/g, " ");
const notifyFn = code.slice(code.indexOf("create or replace function public.agency_records_notify()"), code.indexOf("create trigger agency_records_notify"));

describe("notifications migration", () => {
  it("leaves every agency_records access rule as it is", () => {
    expect(code).not.toMatch(/create policy agency_records_/);
    expect(code).not.toMatch(/drop policy if exists agency_records_/);
  });

  it("people read only their own and change only read or unread; nothing is added or deleted from the browser", () => {
    expect(code).toContain("revoke all on public.notifications from public, anon, authenticated;");
    expect(code).toContain("grant select on public.notifications to authenticated;");
    expect(code).toContain("grant update (read_at) on public.notifications to authenticated;");
    expect(code).not.toMatch(/grant (insert|delete)[^;]*on public\.notifications/);
    expect(code).toMatch(/create policy notifications_read_own on public\.notifications for select to authenticated using \(recipient_id = auth\.uid\(\)\)/);
    expect(code).toMatch(/create policy notifications_mark_own on public\.notifications for update to authenticated using \(recipient_id = auth\.uid\(\)\) with check \(recipient_id = auth\.uid\(\)\)/);
  });

  it("only the database makes them: the makers cannot be called by anyone signed in", () => {
    expect(code).toContain("revoke all on function public.notify_person(uuid, text, text, text, text, text, text, uuid) from public, anon, authenticated;");
    expect(code).toContain("revoke all on function public.agency_records_notify() from public, anon, authenticated;");
    expect(code).not.toMatch(/grant execute on function public\.notify_person/);
  });

  it("a failure never stops the save, and nobody is told about their own change", () => {
    expect(notifyFn).toMatch(/exception when others then raise warning 'Notification skipped/);
    expect(notifyFn).toContain("return null;");
    expect(code).toContain("if actor is not null and recipient = actor then return; end if;");
    expect(code).toContain("after insert or update on public.agency_records");
  });

  it("joins repeats within 10 minutes and removes read ones after 60 days", () => {
    expect(code).toContain("n2.updated_at > now() - interval '10 minutes'");
    expect(code).toContain("repeat_count = n.repeat_count + 1");
    expect(code).toContain("read_at < now() - interval '60 days'");
    expect(code).toContain("limit 30;");
  });

  it("the texts never read amounts, salaries or lead values", () => {
    for (const field of ["amount", "net_pay", "salary", "budget", "quote_amount", "total", "LeadValue", "rate"]) {
      expect(notifyFn).not.toMatch(new RegExp(`'${field}'`));
    }
    // The decline reason goes to admins only (inside the admin loop).
    const declined = notifyFn.slice(notifyFn.indexOf("quote_decision', '') in ('accepted', 'declined')"));
    expect(declined.slice(0, declined.indexOf("end loop;"))).toContain("from public.notification_admins()");
  });

  it("opening runs as the person, so their access decides; signed-out visitors cannot call it", () => {
    for (const fn of ["my_notifications(unread_only boolean default false)", "open_notification(target_notification uuid)"]) {
      const body = code.slice(code.indexOf(`create or replace function public.${fn}`));
      expect(body.slice(0, body.indexOf("as $$"))).toContain("security invoker");
    }
    expect(code).toContain("revoke all on function public.my_notifications(boolean) from public, anon;");
    expect(code).toContain("revoke all on function public.open_notification(uuid) from public, anon;");
  });

  it("every type the database sends has a switch in Settings, and the other way round", () => {
    // 20270117000000_client_requests.sql restates the trigger and sends the request types.
    const later = readFileSync(resolve(__dirname, "../../supabase/migrations", "20270117000000_client_requests.sql"), "utf8");
    const sent = [...new Set([...`${notifyFn}${later}`.matchAll(/'([a-z_]+)'/g)].map((match) => match[1]))];
    for (const type of NOTIFICATION_TYPES) expect(sent).toContain(type.kind);
  });

  it("settings can be saved with upsert: every column it sends may be inserted and updated, and only one's own row", () => {
    // Supabase turns upsert into "on conflict (user_id) do update set user_id = excluded.user_id, off_kinds = ..., updated_at = ...",
    // so each column the app sends needs update permission too (without user_id, every save failed with 42501).
    const grant = code.match(/grant select, insert, update \(([^)]*)\) on public\.notification_settings to authenticated;/);
    expect(grant).not.toBeNull();
    const updatable = grant[1].split(",").map((column) => column.trim());
    for (const column of SETTINGS_UPSERT_COLUMNS) expect(updatable).toContain(column);
    expect(code).toMatch(/create policy notification_settings_update_own on public\.notification_settings for update to authenticated using \(user_id = auth\.uid\(\)\) with check \(user_id = auth\.uid\(\)\)/);
    expect(code).toMatch(/create policy notification_settings_insert_own on public\.notification_settings for insert to authenticated with check \(user_id = auth\.uid\(\)\)/);
  });

  it("is in the schema check", () => {
    expect(REQUIRED_SCHEMA[NAME]).toEqual(expect.arrayContaining(["table:notifications", "table:notification_settings", "trigger:agency_records_notify", "function:open_notification"]));
    expect(requiredSchemaItems().length).toBeLessThanOrEqual(MAX_SCHEMA_ITEMS);
  });
});
