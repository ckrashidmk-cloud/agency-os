import { describe, it, expect, beforeEach } from "vitest";
import { convertProposal, createAdvanceInvoice, projectDescription } from "./proposalConvert";

// A tiny store that, like the database, refuses a second record with the same id.
function makeDb() {
  const tables = { Project: new Map(), Invoice: new Map(), Proposal: new Map() };
  const entity = (name) => ({
    get: async (id) => tables[name].get(id) || null,
    create: async (data) => {
      if (tables[name].has(data.id)) throw Object.assign(new Error("duplicate key value violates unique constraint"), { code: "23505" });
      tables[name].set(data.id, { ...data });
      return { ...data };
    },
    update: async (id, patch) => {
      const next = { ...(tables[name].get(id) || { id }), ...patch };
      tables[name].set(id, next);
      return next;
    },
  });
  return { tables, entities: { Project: entity("Project"), Invoice: entity("Invoice"), Proposal: entity("Proposal") } };
}

const PROPOSAL = {
  id: "p1", proposal_number: "PRO-2026-004", title: "Desk calendar", client_id: "c1", status: "approved",
  currency: "AED", total: 12000, advance_percent: 50, scope: "Design 14 pages", included: "2 concepts", terms: "Net 15",
};

beforeEach(() => { window.__AGENCY_OS_SETTINGS__ = { default_currency: "INR" }; });

describe("convert", () => {
  it("creates the project with the scope, budget and currency, and marks the proposal converted", async () => {
    const db = makeDb();
    db.tables.Proposal.set("p1", { ...PROPOSAL });
    const { project, created } = await convertProposal(PROPOSAL, { db, today: "2026-12-23" });
    expect(created).toBe(true);
    expect(project).toMatchObject({ id: "proposal-p1-project", name: "Desk calendar", client_id: "c1", budget: 12000, currency: "AED", status: "active", proposal_id: "p1" });
    expect(project.description).toBe("Design 14 pages\n\nIncluded: 2 concepts");
    expect(db.tables.Proposal.get("p1")).toMatchObject({ status: "converted", project_id: "proposal-p1-project" });
  });

  it("never creates a second project, whether clicked twice in a row or at once", async () => {
    const db = makeDb();
    await convertProposal(PROPOSAL, { db });
    const again = await convertProposal(PROPOSAL, { db });
    expect(again.created).toBe(false);
    const both = await Promise.all([convertProposal({ ...PROPOSAL, id: "p2" }, { db }), convertProposal({ ...PROPOSAL, id: "p2" }, { db })]);
    expect(both.filter((result) => result.created)).toHaveLength(1);
    expect(db.tables.Project.size).toBe(2);
  });

  it("keeps an older proposal's value as the budget, in the workspace currency", async () => {
    const db = makeDb();
    const { project } = await convertProposal({ id: "old", title: "Old", client_id: "c1", value: 9000, status: "approved" }, { db });
    expect(project).toMatchObject({ budget: 9000, currency: "INR" });
  });
});

describe("advance invoice", () => {
  it("is a draft for the advance, in the proposal's currency, linked to the project, and made once", async () => {
    const db = makeDb();
    const { project } = await convertProposal(PROPOSAL, { db });
    const first = await createAdvanceInvoice(PROPOSAL, project, { db, today: "2026-12-23" });
    expect(first.created).toBe(true);
    expect(first.invoice).toMatchObject({
      id: "proposal-p1-advance", status: "draft", total_amount: 6000, currency: "AED", client_id: "c1", project_id: project.id, proposal_id: "p1", issue_date: "2026-12-23",
    });
    expect(first.invoice.items).toEqual([{ description: "Advance (50%) for Desk calendar", unit: "", hsn_sac: "", quantity: 1, rate: 6000, amount: 6000 }]);
    // A draft has no number yet: it is numbered when marked as sent.
    expect(first.invoice.invoice_number).toBe("");
    expect(first.invoice.balance_due).toBe(6000);
    const second = await createAdvanceInvoice(PROPOSAL, project, { db });
    expect(second.created).toBe(false);
    expect(db.tables.Invoice.size).toBe(1);
    expect(db.tables.Proposal.get("p1").advance_invoice_id).toBe("proposal-p1-advance");
  });

  it("needs an advance percentage", async () => {
    await expect(createAdvanceInvoice({ ...PROPOSAL, advance_percent: 0 }, null, { db: makeDb() })).rejects.toThrow(/advance percentage/);
  });
});

describe("project description", () => {
  it("leaves the terms out", () => {
    expect(projectDescription({ scope: "A", terms: "T", client_provides: "Logo" })).toBe("A\n\nClient provides: Logo");
  });
});
