import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { GRANTS_RULE_AFTER, missingGrants } from "../../scripts/migrationGrants.mjs";

const DIR = "supabase/migrations";
const files = readdirSync(DIR).filter((name) => name.endsWith(".sql")).sort();

describe("every new migration states its own grants (AGENTS.md: never rely on automatic access)", () => {
  it("the rule starts after a migration that exists", () => {
    expect(files).toContain(GRANTS_RULE_AFTER);
  });

  const newer = files.filter((name) => name > GRANTS_RULE_AFTER);
  it(`migrations after ${GRANTS_RULE_AFTER} grant or revoke for service_role, authenticated and anon on everything they create (${newer.length} so far)`, () => {
    const problems = newer.flatMap((name) => missingGrants(readFileSync(`${DIR}/${name}`, "utf8")).map((line) => `${name}: ${line}`));
    expect(problems).toEqual([]);
  });
});

describe("the grants check itself", () => {
  const ok = `
    create table if not exists public.things (id uuid primary key);
    alter table public.things enable row level security;
    grant select, insert, update, delete on public.things to authenticated, service_role;
    revoke all on public.things from anon;
    create or replace function public.do_thing(p uuid) returns void language plpgsql as $$
    begin
      -- grant select on public.things to anon;  (text inside a body never counts)
      perform 1;
    end $$;
    revoke all on function public.do_thing(uuid) from public, anon;
    grant execute on function public.do_thing(uuid) to authenticated, service_role;`;

  it("passes a migration that states all three roles for each object", () => {
    expect(missingGrants(ok)).toEqual([]);
  });

  it("names the object and each role it forgot", () => {
    expect(missingGrants("create table public.things (id int); grant select on public.things to authenticated;"))
      .toEqual(["table public.things: no grant or revoke for service_role, anon"]);
  });

  it("a function needs its own execute grants, not the table's", () => {
    expect(missingGrants(`create table public.things (id int);
      grant all on public.things to service_role, authenticated, anon;
      create function public.do_thing() returns int language sql as $$ select 1 $$;`))
      .toEqual(["function public.do_thing: no grant or revoke for service_role, authenticated, anon"]);
  });

  it("revoke from public does not count for anon or authenticated", () => {
    expect(missingGrants(`create function public.f() returns int language sql as $$ select 1 $$;
      revoke all on function public.f() from public;
      grant execute on function public.f() to service_role;`))
      .toEqual(["function public.f: no grant or revoke for authenticated, anon"]);
  });

  it("grants inside a function body or a comment do not count", () => {
    expect(missingGrants(`create table public.t (id int);
      -- grant all on public.t to service_role, authenticated, anon;
      create function public.g() returns void language plpgsql as $body$
      begin execute 'grant all on public.t to service_role, authenticated, anon'; end $body$;
      grant execute on function public.g() to service_role, authenticated, anon;`))
      .toEqual(["table public.t: no grant or revoke for service_role, authenticated, anon"]);
  });

  it("a similar name does not count (public.things_log is not public.things)", () => {
    expect(missingGrants(`create table public.things (id int);
      grant all on public.things_log to service_role, authenticated, anon;`))
      .toEqual(["table public.things: no grant or revoke for service_role, authenticated, anon"]);
  });

  it("covers views, sequences and serial columns, and accepts 'all … in schema public'", () => {
    expect(missingGrants(`create view public.v as select 1; create sequence public.n;
      create table public.s (id bigserial);
      grant select on public.v, public.s to service_role, authenticated, anon;`))
      .toEqual(["sequence public.n: no grant or revoke for service_role, authenticated, anon",
        "sequence public.(the serial column's sequence): no grant or revoke for service_role, authenticated, anon"]);
    expect(missingGrants(`create table public.s (id bigserial); create sequence public.n;
      grant all on all tables in schema public to service_role, authenticated, anon;
      grant usage on all sequences in schema public to service_role;
      revoke all on all sequences in schema public from authenticated, anon;`)).toEqual([]);
  });

  it("the earlier migrations relied on automatic access, which is why the rule starts now", () => {
    const older = files.filter((name) => name <= GRANTS_RULE_AFTER);
    expect(older.some((name) => missingGrants(readFileSync(`${DIR}/${name}`, "utf8")).length > 0)).toBe(true);
  });
});
