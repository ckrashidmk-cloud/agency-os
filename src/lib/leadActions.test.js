import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({ store: {} }));
vi.mock("@/lib/dataClient", () => {
  const key = (name, id) => `${name}:${id}`;
  const entity = (name) => ({
    get: async (id) => mocks.store[key(name, id)] || null,
    filter: async (conditions) => Object.entries(mocks.store).filter(([k, v]) => k.startsWith(`${name}:`) && Object.entries(conditions).every(([f, x]) => v[f] === x)).map(([, v]) => v),
    create: async (data) => {
      const id = data.id || `${name}-${Object.keys(mocks.store).length + 1}`;
      if (mocks.store[key(name, id)]) throw Object.assign(new Error("duplicate key value"), { code: "23505" });
      mocks.store[key(name, id)] = { ...data, id };
      return mocks.store[key(name, id)];
    },
    update: async (id, patch) => { mocks.store[key(name, id)] = { ...mocks.store[key(name, id)], ...patch }; return mocks.store[key(name, id)]; },
    delete: async (id) => { delete mocks.store[key(name, id)]; },
  });
  return { db: { entities: new Proxy({}, { get: (_t, name) => entity(String(name)) }) } };
});

import { createClientFromLead, deleteLead, logLeadActivity, saveLead, setLeadStage } from "./leadActions";
import { quickLead } from "./leads";

const all = (name) => Object.entries(mocks.store).filter(([k]) => k.startsWith(`${name}:`)).map(([, v]) => v);

beforeEach(() => {
  window.__AGENCY_OS_SETTINGS__ = { default_currency: "INR", timezone: "Asia/Kolkata" };
  mocks.store = {};
});

describe("lead actions", () => {
  it("quick add saves a lead you own, with no value record", async () => {
    const lead = await saveLead(quickLead({ name: "Anu", phone: "9847012345", service: "Logo", next_follow_up: "2026-12-26" }, { userId: "me" }));
    expect(lead).toMatchObject({ name: "Anu", owner_id: "me", stage: "new", next_follow_up: "2026-12-26" });
    expect(all("LeadValue")).toEqual([]);
  });

  it("the value is saved in its own record, only for people who may", async () => {
    const lead = await saveLead({ name: "Anu", owner_id: "me" }, { value: { amount: "25000", currency: "INR" }, canEditValue: true });
    expect(mocks.store[`LeadValue:${lead.id}`]).toMatchObject({ lead_id: lead.id, amount: 25000, currency: "INR" });
    expect(mocks.store[`Lead:${lead.id}`]).not.toHaveProperty("amount");
    const helperEdit = await saveLead({ ...lead, notes: "Called" }, { existing: lead, value: { amount: "1", currency: "INR" }, canEditValue: false });
    expect(helperEdit.notes).toBe("Called");
    expect(mocks.store[`LeadValue:${lead.id}`].amount).toBe(25000);
  });

  it("lost needs a reason; won and lost record the day closed, reopening clears it", async () => {
    const lead = await saveLead({ name: "Anu", owner_id: "me" });
    await expect(setLeadStage(lead, "lost")).rejects.toThrow("Give a reason");
    const lost = await setLeadStage(lead, "lost", { lostReason: "Went elsewhere" });
    expect(lost).toMatchObject({ stage: "lost", lost_reason: "Went elsewhere" });
    expect(lost.closed_on).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(await setLeadStage(lost, "contacted")).toMatchObject({ lost_reason: "", closed_on: "" });
  });

  it("logging a call can set the next follow-up", async () => {
    const lead = await saveLead({ name: "Anu", owner_id: "me" });
    await logLeadActivity(lead, { type: "call", note: "Wants a quote", date: "2026-12-25", nextFollowUp: "2026-12-28" }, { userId: "me" });
    expect(all("LeadActivity")).toEqual([expect.objectContaining({ lead_id: lead.id, type: "call", note: "Wants a quote", by: "me" })]);
    expect(mocks.store[`Lead:${lead.id}`].next_follow_up).toBe("2026-12-28");
  });

  it("won: the client is created once, even on a double click, and proposals from the lead get it", async () => {
    const lead = await saveLead({ name: "Anu", company: "Kochi Foods", phone: "9847012345", owner_id: "me", stage: "won" });
    mocks.store["Proposal:p1"] = { id: "p1", lead_id: lead.id, client_id: null };
    const results = await Promise.all([createClientFromLead(lead), createClientFromLead(lead)]);
    expect(all("Client")).toHaveLength(1);
    expect(results.map((result) => result.created).sort()).toEqual([false, true]);
    expect(mocks.store[`Lead:${lead.id}`].client_id).toBe(`client-from-lead-${lead.id}`);
    expect(mocks.store["Proposal:p1"].client_id).toBe(`client-from-lead-${lead.id}`);
  });

  it("won: can link an existing client instead; only won leads become clients", async () => {
    mocks.store["Client:c1"] = { id: "c1", company_name: "Kochi Foods" };
    const open = await saveLead({ name: "Anu", owner_id: "me" });
    await expect(createClientFromLead(open)).rejects.toThrow("Mark the lead as won first.");
    const won = await setLeadStage(open, "won");
    expect(await createClientFromLead(won, { linkClientId: "c1" })).toMatchObject({ created: false, client: { id: "c1" } });
    expect(all("Client")).toHaveLength(1);
  });

  it("deleting a lead removes its value and history, never the client", async () => {
    const lead = await saveLead({ name: "Anu", owner_id: "me", stage: "won" }, { value: { amount: 5, currency: "INR" }, canEditValue: true });
    await createClientFromLead(lead);
    await logLeadActivity(lead, { type: "note", note: "x" }, { userId: "me" });
    await deleteLead(mocks.store[`Lead:${lead.id}`]);
    expect([all("Lead"), all("LeadValue"), all("LeadActivity")]).toEqual([[], [], []]);
    expect(all("Client")).toHaveLength(1);
  });
});
