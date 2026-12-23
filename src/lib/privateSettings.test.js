import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { REQUIRED_SCHEMA } from "./schemaCheck";

const mocks = vi.hoisted(() => ({ result: {}, upserted: null }));
vi.mock("@/lib/supabaseClient", () => ({
  requireSupabase: () => ({
    from: () => {
      const query = {
        select: () => query,
        eq: () => query,
        maybeSingle: async () => mocks.result,
        single: async () => mocks.result,
        upsert: (row) => { mocks.upserted = row; return query; },
      };
      return query;
    },
  }),
}));

import { privateSettingsService } from "./privateSettingsService";

const FILE = "20270104000000_agency_private_settings.sql";
const sql = readFileSync(resolve(__dirname, "../../supabase/migrations", FILE), "utf8");
const code = sql.replace(/--.*$/gm, "");

describe("bank details migration", () => {
  it("turns on row-level security and gives signed-out visitors nothing", () => {
    expect(code).toMatch(/alter table public\.agency_private_settings enable row level security/);
    expect(code).toMatch(/revoke all on public\.agency_private_settings from public, anon, authenticated/);
    expect(code).not.toMatch(/grant[^;]*\bto\s+anon/i);
  });

  it("lets only active admins read, create or change it, and has no delete rule", () => {
    const policies = code.match(/create policy[\s\S]*?;/g) || [];
    expect(policies).toHaveLength(3);
    for (const kind of ["select", "insert", "update"]) {
      const policy = policies.find((text) => new RegExp(`for ${kind} to authenticated`).test(text));
      expect(policy, kind).toBeDefined();
      expect(policy).toMatch(/public\.is_active_agency_staff\(\) and public\.is_agency_admin\(\)/);
    }
    expect(code).not.toMatch(/for (delete|all)\b/);
  });

  it("does not touch the shared records rules", () => {
    expect(code).not.toMatch(/agency_records/);
  });

  it("is listed in the startup database check", () => {
    expect(REQUIRED_SCHEMA[FILE]).toEqual(expect.arrayContaining(["table:agency_private_settings", "trigger:agency_private_settings_touch"]));
  });
});

describe("bank details service", () => {
  beforeEach(() => {
    mocks.result = {};
    mocks.upserted = null;
  });

  it("reads the stored details into the form", async () => {
    mocks.result = { data: { bank_india: { ifsc: "HDFC0001234" }, bank_uae: { iban: "AE07" } }, error: null };
    const { available, bank } = await privateSettingsService.load();
    expect(available).toBe(true);
    expect(bank.india_ifsc).toBe("HDFC0001234");
    expect(bank.uae_iban).toBe("AE07");
    expect(bank.india_bank_name).toBe("");
  });

  it("says it is not set up yet before the migration runs", async () => {
    mocks.result = { data: null, error: { code: "PGRST205", message: "Could not find the table 'public.agency_private_settings' in the schema cache" } };
    expect(await privateSettingsService.load()).toMatchObject({ available: false });
  });

  it("a refused read gives a plain message, with the cause kept apart", async () => {
    mocks.result = { data: null, error: { code: "42501", message: "permission denied for table agency_private_settings" } };
    const error = await privateSettingsService.load().catch((caught) => caught);
    expect(error.message).toBe("Bank details could not be loaded. Try again.");
    expect(error.technical).toMatch(/permission denied/);
  });

  it("saves both regions as their own groups, trimmed", async () => {
    mocks.result = { data: { bank_india: {}, bank_uae: {} }, error: null };
    await privateSettingsService.save({ india_bank_name: " HDFC Bank ", uae_swift: "EBILAEAD" });
    expect(mocks.upserted.id).toBe(true);
    expect(mocks.upserted.bank_india).toMatchObject({ bank_name: "HDFC Bank", ifsc: "" });
    expect(mocks.upserted.bank_uae).toMatchObject({ swift: "EBILAEAD" });
  });
});
