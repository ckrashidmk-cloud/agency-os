// Step 0b (20270127000000_table_rights.sql): anon and authenticated hold exactly the rights
// the migrations grant on public, starting from a project with Supabase's automatic
// rights (live) or without them (the test project).
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { MIGRATIONS_DIR, addPeople, as, attempt, migratedDatabase } from "@/test/pgDatabase";
import { PEOPLE, appSaves } from "@/test/workspaceScenario";
import { RIGHTS_LISTING_SQL, TABLE_RIGHTS } from "../../scripts/testCopy.mjs";

const RIGHTS = "20270127000000_table_rights.sql";
const rightsSql = readFileSync(resolve(MIGRATIONS_DIR, RIGHTS), "utf8");

/** Every right anon, authenticated and PUBLIC hold on public tables, columns and sequences. */
export async function rightsListing(db) {
  await as(db, null);
  const { rows } = await db.query(`${RIGHTS_LISTING_SQL} order by 1`);
  return rows.map((row) => row.line);
}

async function defaultRights(db) {
  const { rows } = await db.query(`
    select coalesce(d.defaclnamespace::regnamespace::text, '(all)') || ' ' || d.defaclobjtype::text || ' ' ||
      coalesce(nullif(pg_get_userbyid(a.grantee), ''), 'PUBLIC') || ' ' || a.privilege_type as line
    from pg_default_acl d, aclexplode(d.defaclacl) a
    where pg_get_userbyid(d.defaclrole) = current_user
      and (a.grantee = 0 or pg_get_userbyid(a.grantee) in ('anon', 'authenticated'))
    order by 1`);
  return rows.map((row) => row.line);
}

const EXPECTED = TABLE_RIGHTS;

const sorted = (lines) => [...lines].sort();

describe("step 0b: table rights", () => {
  it("before it, live holds rights on 4 tables and a sequence that the test project does not", async () => {
    const live = await migratedDatabase({ start: "live", until: RIGHTS });
    const test = await migratedDatabase({ start: "test", until: RIGHTS });
    const extra = (await rightsListing(live)).filter((line) => !(new Set(sorted(EXPECTED))).has(line));
    expect(new Set(extra.map((line) => line.split(/[ .]/)[0]))).toEqual(new Set([
      "agency_profiles", "agency_records", "staff_invitations", "stripe_webhook_events", "task_stage_events_id_seq",
    ]));
    expect(extra).toContain("agency_records anon TRUNCATE");
    expect(extra).toContain("agency_records authenticated TRIGGER");
    expect(extra).toContain("agency_profiles authenticated REFERENCES");
    // The test project already holds exactly the list.
    expect(sorted(await rightsListing(test))).toEqual(EXPECTED);
  }, 120000);

  it("after it, both projects hold exactly the list, and the same automatic rights", async () => {
    const live = await migratedDatabase({ start: "live" });
    const test = await migratedDatabase({ start: "test" });
    expect(sorted(await rightsListing(live))).toEqual(EXPECTED);
    expect(sorted(await rightsListing(test))).toEqual(EXPECTED);
    expect(await defaultRights(live)).toEqual(await defaultRights(test));
    // New objects made later get nothing for anon, authenticated or PUBLIC.
    for (const db of [live, test]) {
      await as(db, null);
      await db.exec(`create table public.later_table (id int primary key);
        create sequence public.later_seq;
        create function public.later_function() returns int language sql as 'select 1';`);
      const lines = await rightsListing(db);
      expect(lines.filter((line) => line.startsWith("later_"))).toEqual([]);
      const { rows } = await db.query(`select
        has_function_privilege('anon', 'public.later_function()', 'execute') as anon,
        has_function_privilege('authenticated', 'public.later_function()', 'execute') as authenticated,
        has_function_privilege('service_role', 'public.later_function()', 'execute') as service`);
      expect(rows[0]).toEqual({ anon: false, authenticated: false, service: true });
    }
  }, 120000);

  it("is safe to run twice", async () => {
    const db = await migratedDatabase();
    const before = [await rightsListing(db), await defaultRights(db)];
    await as(db, null);
    await db.exec(rightsSql);
    expect([await rightsListing(db), await defaultRights(db)]).toEqual(before);
  }, 120000);

  it("stops and changes nothing when public has a table it does not know", async () => {
    const db = await migratedDatabase({ until: RIGHTS });
    await as(db, null);
    await db.exec("create table public.surprise (id int)");
    const before = [await rightsListing(db), await defaultRights(db)];
    const result = await attempt(db, rightsSql);
    expect(result.error).toMatch(/Nothing was changed\. These tables or sequences in public are not in this migration's list: surprise\./);
    expect([await rightsListing(db), await defaultRights(db)]).toEqual(before);
  }, 120000);

  it("takes away no right the app uses: the saves of app version d2031e2 give the same results", async () => {
    const before = await migratedDatabase({ until: RIGHTS });
    const after = await migratedDatabase({ until: "20270128000000" });
    const a = await appSaves(before, await addPeople(before, PEOPLE));
    const b = await appSaves(after, await addPeople(after, PEOPLE));
    expect(b).toEqual(a);
  }, 180000);

  it("signed-out visitors can no longer touch the four tables", async () => {
    const db = await migratedDatabase();
    await as(db, null);
    await db.exec("set role anon");
    for (const table of ["agency_profiles", "agency_records", "staff_invitations", "stripe_webhook_events"]) {
      expect((await attempt(db, `select count(*) from public.${table}`)).code).toBe("42501");
      expect((await attempt(db, `truncate public.${table}`)).code).toBe("42501");
    }
    await db.exec("reset role");
  }, 120000);
});
