import { describe, it, expect } from "vitest";
import { canDeleteClient, countClientLinks, CLIENT_LINKED_ENTITIES } from "./clientLinks";

function fakeDb(records = {}, failing = []) {
  return {
    entities: new Proxy({}, {
      get: (_target, entity) => ({
        filter: async ({ client_id }) => {
          if (failing.includes(entity)) throw new Error("permission denied");
          return { items: (records[entity] || []).filter((row) => row.client_id === client_id) };
        },
      }),
    }),
  };
}

describe("client linked records", () => {
  it("counts posts, plans and campaigns that belong to the client", async () => {
    const db = fakeDb({
      SocialPost: [{ client_id: "c1" }, { client_id: "c1" }, { client_id: "c2" }],
      MonthlyPlan: [{ client_id: "c1" }],
      Campaign: [{ client_id: "c1" }],
    });
    const result = await countClientLinks(db, "c1");
    expect(result.failed).toEqual([]);
    expect(result.links).toEqual([
      { entity: "SocialPost", label: "Content posts", count: 2 },
      { entity: "MonthlyPlan", label: "Monthly plans", count: 1 },
      { entity: "Campaign", label: "Campaigns", count: 1 },
    ]);
    expect(canDeleteClient(result)).toBe(false);
  });

  it("allows deleting only when nothing is linked", async () => {
    const result = await countClientLinks(fakeDb({ SocialPost: [{ client_id: "other" }] }), "c1");
    expect(result).toEqual({ links: [], failed: [] });
    expect(canDeleteClient(result)).toBe(true);
  });

  it("blocks deleting when a list cannot be checked", async () => {
    const result = await countClientLinks(fakeDb({}, ["Invoice"]), "c1");
    expect(result.failed).toEqual(["Invoices"]);
    expect(canDeleteClient(result)).toBe(false);
  });

  it("checks every entity that stores a client_id", () => {
    expect(CLIENT_LINKED_ENTITIES.map((item) => item.entity)).toEqual(expect.arrayContaining([
      "SocialPost", "MonthlyPlan", "Campaign", "Project", "Task", "Invoice", "Income", "Proposal",
    ]));
  });
});
