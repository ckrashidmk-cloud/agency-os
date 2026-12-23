import { describe, it, expect, vi, beforeEach } from "vitest";
import { readdirSync } from "node:fs";
import path from "node:path";

vi.mock("@/lib/supabaseClient", () => ({ supabase: null }));

import {
  REQUIRED_SCHEMA,
  MAX_SCHEMA_ITEMS,
  SCHEMA_CHECK_MIGRATION,
  requiredSchemaItems,
  migrationsForMissing,
  runSchemaCheck,
  checkSchemaOnce,
  resetSchemaCheckCache,
} from "./schemaCheck";

const ITEM_FORMAT = /^(table:[a-z0-9_]+|column:[a-z0-9_]+\.[a-z0-9_]+|function:[a-z0-9_]+|trigger:[a-z0-9_]+)$/;
const clientReturning = (result) => ({ rpc: vi.fn(() => Promise.resolve(result)) });

describe("REQUIRED_SCHEMA", () => {
  it("names real migration files", () => {
    const files = readdirSync(path.resolve(process.cwd(), "supabase/migrations"));
    for (const migration of [...Object.keys(REQUIRED_SCHEMA), SCHEMA_CHECK_MIGRATION]) expect(files).toContain(migration);
  });

  it("uses the item format the database function understands, within the limit", () => {
    const items = requiredSchemaItems();
    expect(items.length).toBeLessThanOrEqual(MAX_SCHEMA_ITEMS);
    for (const item of items) expect(item).toMatch(ITEM_FORMAT);
    expect(items).toContain("column:agency_profiles.customer_owner");
    expect(items).toContain("trigger:agency_records_reset_client_decision_on_resubmit");
  });

  it("refuses to send more than the limit", () => {
    const big = { "x.sql": Array.from({ length: MAX_SCHEMA_ITEMS + 1 }, (_, i) => `table:t${i}`) };
    expect(() => requiredSchemaItems(big)).toThrow(/at most 200/);
  });
});

describe("migrationsForMissing", () => {
  it("maps missing items to their migration files, once each", () => {
    expect(migrationsForMissing(["table:agency_email_activity", "function:respond_to_portal_post", "trigger:agency_records_sync_portal_post"]))
      .toEqual(["20261115100000_email_activity.sql", "20261228100000_portal_posts.sql"]);
  });
});

describe("runSchemaCheck", () => {
  beforeEach(() => vi.spyOn(console, "warn").mockImplementation(() => {}));

  it("sends every required item and reports ok when nothing is missing", async () => {
    const client = clientReturning({ data: [], error: null });
    await expect(runSchemaCheck(client)).resolves.toEqual({ status: "ok" });
    expect(client.rpc).toHaveBeenCalledWith("agency_missing_schema", { expected: requiredSchemaItems() });
  });

  it("lists the migrations to run when items are missing", async () => {
    const client = clientReturning({ data: ["trigger:agency_records_enforce_client_approved_media"], error: null });
    await expect(runSchemaCheck(client)).resolves.toEqual({ status: "missing", migrations: ["20261229000000_client_approved_changes.sql"] });
  });

  it("names the schema check migration when the function does not exist", async () => {
    const client = clientReturning({ data: null, error: { code: "PGRST202", message: "Could not find the function" } });
    await expect(runSchemaCheck(client)).resolves.toEqual({ status: "missing", migrations: [SCHEMA_CHECK_MIGRATION] });
  });

  it("shows nothing and warns on a network error", async () => {
    const client = { rpc: vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))) };
    await expect(runSchemaCheck(client)).resolves.toEqual({ status: "unknown" });
    expect(console.warn).toHaveBeenCalled();
  });

  it("shows nothing and warns on another database error", async () => {
    const client = clientReturning({ data: null, error: { code: "42501", message: "Only an administrator can check the database." } });
    await expect(runSchemaCheck(client)).resolves.toEqual({ status: "unknown" });
    expect(console.warn).toHaveBeenCalled();
  });

  it("shows nothing and warns when the check times out", async () => {
    vi.useFakeTimers();
    try {
      const client = { rpc: vi.fn(() => new Promise(() => {})) };
      const result = runSchemaCheck(client);
      await vi.advanceTimersByTimeAsync(10000);
      await expect(result).resolves.toEqual({ status: "unknown" });
      expect(console.warn).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows nothing without a Supabase client", async () => {
    await expect(runSchemaCheck(null)).resolves.toEqual({ status: "unknown" });
  });
});

describe("checkSchemaOnce", () => {
  beforeEach(() => resetSchemaCheckCache());

  it("runs once per user per session unless forced", async () => {
    const client = clientReturning({ data: [], error: null });
    await checkSchemaOnce("u1", { client });
    await checkSchemaOnce("u1", { client });
    expect(client.rpc).toHaveBeenCalledTimes(1);
    await checkSchemaOnce("u1", { client, force: true });
    expect(client.rpc).toHaveBeenCalledTimes(2);
  });
});
