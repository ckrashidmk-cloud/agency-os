import { beforeEach, describe, expect, it, vi } from "vitest";

// A stand-in for the Supabase query builder: records each call and resolves with `result`.
let result;
const calls = [];
const builder = new Proxy({}, {
  get(_target, prop) {
    if (prop === "then") return (resolve, reject) => Promise.resolve(result).then(resolve, reject);
    return (...args) => { calls.push([prop, ...args]); return builder; };
  },
});

vi.mock("@/lib/supabaseClient", () => ({ requireSupabase: () => builder }));

const { db } = await import("./dataClient");

describe("dataClient delete", () => {
  beforeEach(() => { calls.length = 0; });

  it("succeeds when a row was deleted", async () => {
    result = { data: [{ record_id: "m1" }], error: null };
    await expect(db.entities.MediaAsset.delete("m1")).resolves.toEqual({});
    expect(calls).toContainEqual(["eq", "record_id", "m1"]);
    expect(calls).toContainEqual(["select", "record_id"]);
  });

  it("reports an error when nothing was deleted (refused or already gone)", async () => {
    result = { data: [], error: null };
    await expect(db.entities.MediaAsset.delete("m1")).rejects.toThrow("Nothing was deleted");
  });

  it("passes on database errors", async () => {
    result = { data: null, error: new Error("boom") };
    await expect(db.entities.MediaAsset.delete("m1")).rejects.toThrow("boom");
  });
});
