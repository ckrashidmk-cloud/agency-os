import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({ store: {}, creates: [], updates: [], failCreate: null }));
vi.mock("@/lib/supabaseClient", () => ({ supabase: { rpc: vi.fn() }, isDevelopmentAuthBypass: false, isSupabaseConfigured: true }));
vi.mock("@/lib/dataClient", () => {
  const entity = (name) => ({
    get: async (id) => mocks.store[`${name}:${id}`] || null,
    list: async () => Object.entries(mocks.store).filter(([key]) => key.startsWith(`${name}:`)).map(([, value]) => value),
    create: async (data) => {
      const fail = mocks.failCreate?.(name, data);
      if (fail) throw fail;
      if (mocks.store[`${name}:${data.id}`]) throw Object.assign(new Error("duplicate key value"), { code: "23505" });
      mocks.store[`${name}:${data.id}`] = data;
      mocks.creates.push([name, data]);
      return data;
    },
    update: async (id, patch) => {
      mocks.store[`${name}:${id}`] = { ...mocks.store[`${name}:${id}`], ...patch, id };
      mocks.updates.push([name, id, patch]);
      return mocks.store[`${name}:${id}`];
    },
  });
  return { db: { entities: new Proxy({}, { get: (_t, name) => entity(String(name)) }) } };
});

import {
  dateInMonth, draftFromSchedule, duePeriods, makeDraft, nextPeriod, periodDates, resolvePeriods, resumePatch,
  runRecurring, scheduleAction, skipNextPatch,
} from "./recurring";

const schedule = (extra = {}) => ({
  id: "s1", name: "Retainer", client_id: "c1", currency: "INR", status: "active",
  items: [{ description: "Social media", quantity: 1, rate: 20000 }], due_days: 7,
  start_date: "2026-01-31", repeat: "monthly", day_of_month: 31, end_date: "", last_period: "", ...extra,
});
const drafts = () => mocks.creates.filter(([name]) => name === "Invoice").map(([, record]) => record);

beforeEach(() => {
  window.__AGENCY_OS_SETTINGS__ = { default_currency: "INR", timezone: "Asia/Kolkata" };
  mocks.store = {};
  mocks.creates = [];
  mocks.updates = [];
  mocks.failCreate = null;
});

describe("period dates", () => {
  it("uses the month's last day when it has no such day, including leap years", () => {
    expect(periodDates(schedule(), "2026-06-30")).toEqual(["2026-01-31", "2026-02-28", "2026-03-31", "2026-04-30", "2026-05-31", "2026-06-30"]);
    expect(dateInMonth(2028, 2, 31)).toBe("2028-02-29");
    expect(dateInMonth(2026, 13, 15)).toBe("2027-01-15");
  });

  it("starts at the first period on or after the start date", () => {
    expect(periodDates(schedule({ start_date: "2026-12-10", day_of_month: 5 }), "2027-02-28")).toEqual(["2027-01-05", "2027-02-05"]);
  });

  it("repeats quarterly and yearly from the start month", () => {
    expect(periodDates(schedule({ start_date: "2026-04-01", day_of_month: 1, repeat: "quarterly" }), "2027-04-01")).toEqual(["2026-04-01", "2026-07-01", "2026-10-01", "2027-01-01", "2027-04-01"]);
    expect(periodDates(schedule({ start_date: "2024-02-29", day_of_month: 29, repeat: "yearly" }), "2028-03-01")).toEqual(["2024-02-29", "2025-02-28", "2026-02-28", "2027-02-28", "2028-02-29"]);
  });

  it("stops at the end date; until stopped has no end", () => {
    expect(periodDates(schedule({ end_date: "2026-03-15" }), "2026-12-31")).toEqual(["2026-01-31", "2026-02-28"]);
    expect(nextPeriod(schedule({ end_date: "2026-03-15", last_period: "2026-02-28" }))).toBe("");
    expect(nextPeriod(schedule({ last_period: "2026-02-28" }))).toBe("2026-03-31");
  });
});

describe("what is due", () => {
  it("one due period is made; several are listed and none made", () => {
    expect(scheduleAction(schedule({ last_period: "2026-11-30" }), "2026-12-31")).toEqual({ action: "make", periods: ["2026-12-31"] });
    // A late run: opened 3 days after the date, still one period.
    expect(scheduleAction(schedule({ last_period: "2026-10-31" }), "2026-12-03").action).toBe("make");
    expect(scheduleAction(schedule({ last_period: "2026-09-30" }), "2026-12-31")).toEqual({ action: "review", periods: ["2026-10-31", "2026-11-30", "2026-12-31"] });
    expect(scheduleAction(schedule({ last_period: "2026-12-31" }), "2026-12-31").action).toBe("none");
  });

  it("paused makes nothing; after a resume, even one period is listed, not made", () => {
    expect(scheduleAction(schedule({ last_period: "2026-11-30", status: "paused" }), "2026-12-31").action).toBe("none");
    const resumed = schedule({ last_period: "2026-11-30", ...resumePatch() });
    expect(scheduleAction(resumed, "2026-12-31")).toEqual({ action: "review", periods: ["2026-12-31"] });
  });

  it("skip next passes over one period", () => {
    const s = schedule({ last_period: "2026-11-30" });
    expect(skipNextPatch(s)).toEqual({ last_period: "2026-12-31" });
    expect(duePeriods({ ...s, ...skipNextPatch(s) }, "2026-12-31")).toEqual([]);
  });
});

describe("making drafts", () => {
  it("makes a DRAFT with the period's dates and the schedule's prices now; never sent", () => {
    const draft = draftFromSchedule(schedule({ tax_enabled: true, tax_type: "igst", tax_rate: 18 }), "2026-12-31");
    expect(draft).toMatchObject({
      id: "rec-s1-2026-12-31", status: "draft", issue_date: "2026-12-31", due_date: "2027-01-07",
      subtotal: 20000, tax_amount: 3600, total_amount: 23600, balance_due: 23600, recurring_id: "s1", recurring_period: "2026-12-31", client_id: "c1",
    });
    expect(draft.sent_date).toBeUndefined();
    expect(draft.invoice_number).toBeUndefined();
  });

  it("once per period: two tabs, a retry or a refused duplicate never make a second", async () => {
    const s = schedule({ last_period: "2026-11-30" });
    await Promise.all([makeDraft(s, "2026-12-31"), makeDraft(s, "2026-12-31")]);
    await makeDraft(s, "2026-12-31");
    expect(drafts()).toHaveLength(1);
    // The database refuses a second draft for the period even with another id.
    mocks.store = {};
    mocks.creates = [];
    mocks.failCreate = (name) => (name === "Invoice" ? Object.assign(new Error("A draft for this recurring invoice and period already exists."), { code: "23505" }) : null);
    await expect(makeDraft(s, "2026-12-31")).resolves.toMatchObject({ created: false });
  });

  it("changing the price changes only drafts made later", async () => {
    mocks.store["RecurringInvoice:s1"] = schedule({ last_period: "2026-10-31" });
    await runRecurring("2026-11-30");
    mocks.store["RecurringInvoice:s1"] = { ...mocks.store["RecurringInvoice:s1"], items: [{ description: "Social media", quantity: 1, rate: 25000 }] };
    await runRecurring("2026-12-31");
    expect(drafts().map((draft) => [draft.issue_date, draft.total_amount])).toEqual([["2026-11-30", 20000], ["2026-12-31", 25000]]);
  });

  it("the background run makes one due draft, lists missed periods and makes none of them", async () => {
    mocks.store["RecurringInvoice:s1"] = schedule({ last_period: "2026-11-30" });
    mocks.store["RecurringInvoice:s2"] = schedule({ id: "s2", last_period: "2026-08-31" });
    const result = await runRecurring("2026-12-31");
    expect(result.made.map((draft) => draft.id)).toEqual(["rec-s1-2026-12-31"]);
    expect(result.review).toEqual([{ schedule: expect.objectContaining({ id: "s2" }), periods: ["2026-09-30", "2026-10-31", "2026-11-30", "2026-12-31"] }]);
    expect(drafts()).toHaveLength(1);
    expect(mocks.store["RecurringInvoice:s1"].last_period).toBe("2026-12-31");
    // Running again the same day makes nothing new.
    await runRecurring("2026-12-31");
    expect(drafts()).toHaveLength(1);
  });

  it("choosing from the list makes the chosen periods and skips the rest", async () => {
    const s = schedule({ last_period: "2026-08-31", needs_review: true });
    mocks.store["RecurringInvoice:s1"] = s;
    const listed = ["2026-09-30", "2026-10-31", "2026-11-30", "2026-12-31"];
    await resolvePeriods(s, { make: ["2026-12-31"], listed });
    expect(drafts().map((draft) => draft.issue_date)).toEqual(["2026-12-31"]);
    expect(mocks.store["RecurringInvoice:s1"]).toMatchObject({ last_period: "2026-12-31", needs_review: false });
  });

  it("a failed period stays listed so it can be tried again", async () => {
    const s = schedule({ last_period: "2026-09-30" });
    mocks.store["RecurringInvoice:s1"] = s;
    mocks.failCreate = (name, data) => (data.recurring_period === "2026-11-30" ? new Error("network down") : null);
    const result = await resolvePeriods(s, { make: ["2026-10-31", "2026-11-30", "2026-12-31"] });
    expect(result.failed.map((item) => item.period)).toEqual(["2026-11-30"]);
    expect(mocks.store["RecurringInvoice:s1"].last_period).toBe("2026-10-31");
    mocks.failCreate = null;
    await resolvePeriods(mocks.store["RecurringInvoice:s1"], { make: ["2026-11-30", "2026-12-31"] });
    expect(drafts().map((draft) => draft.issue_date)).toEqual(["2026-10-31", "2026-12-31", "2026-11-30"]);
    expect(mocks.store["RecurringInvoice:s1"].last_period).toBe("2026-12-31");
  });
});
