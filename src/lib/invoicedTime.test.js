import { describe, it, expect, vi } from "vitest";
import {
  TimeProblemError, clientOfTime, hourlyRateFor, isUnbilledTime, needsTimeCheck, syncInvoicedTime, timeLines,
  timeLinesWithoutRate, timeLinkChanges, timeProblems, unbilledMinutes, unbilledTimeFor,
} from "./invoicedTime";

const done = { is_billable: true, duration_minutes: 60, start_time: "2026-12-01T09:00:00Z", end_time: "2026-12-01T10:00:00Z" };
const taskMap = { t1: { id: "t1", title: "Logo design", client_id: "c1" }, t2: { id: "t2", title: "Website", project_id: "p1" }, t3: { id: "t3", title: "Other client", client_id: "c2" } };
const projectMap = { p1: { id: "p1", client_id: "c1" } };

describe("which time is unbilled", () => {
  it("counts finished billable time not on an invoice", () => {
    expect(isUnbilledTime(done)).toBe(true);
    expect(isUnbilledTime({ ...done, invoice_id: "inv-1" })).toBe(false);
    expect(isUnbilledTime({ ...done, already_invoiced: true })).toBe(false);
    expect(isUnbilledTime({ ...done, is_billable: false })).toBe(false);
  });

  it("never offers a running timer", () => {
    expect(isUnbilledTime({ ...done, end_time: undefined })).toBe(false);
  });

  it("finds a client's time through the task or the task's project", () => {
    expect(clientOfTime({ task_id: "t1" }, { taskMap, projectMap })).toBe("c1");
    expect(clientOfTime({ task_id: "t2" }, { taskMap, projectMap })).toBe("c1");
    const logs = [
      { ...done, id: "a", task_id: "t1" },
      { ...done, id: "b", task_id: "t2" },
      { ...done, id: "c", task_id: "t3" },
      { ...done, id: "d", task_id: "t1", invoice_id: "inv-9" },
    ];
    expect(unbilledTimeFor("c1", logs, { taskMap, projectMap }).map((log) => log.id)).toEqual(["a", "b"]);
  });

  it("Unbilled hours on the Dashboard leaves out invoiced and already-invoiced time", () => {
    expect(unbilledMinutes([done, { ...done, invoice_id: "x" }, { ...done, already_invoiced: true }, { ...done, duration_minutes: 30 }])).toBe(90);
  });

  it('says "Check time" only for entries over 12 hours', () => {
    expect(needsTimeCheck({ duration_minutes: 720 })).toBe(false);
    expect(needsTimeCheck({ duration_minutes: 721 })).toBe(true);
  });
});

describe("rate for time lines", () => {
  it("uses the client's hourly rate in the client's currency", () => {
    expect(hourlyRateFor({ budget_type: "hourly", budget_amount: 1500, currency: "INR" }, "INR")).toEqual({ rate: 1500, reason: "" });
  });

  it("reads budget_amount from a real client record, as the client form saves it", () => {
    // What ClientDialog saves for an hourly client in the workspace currency.
    const client = { id: "c1", company_name: "Kochi Foods", status: "active", budget_type: "hourly", budget_amount: 150, currency: null };
    expect(hourlyRateFor(client, "INR", "INR")).toEqual({ rate: 150, reason: "" });
    // The old field name is not read.
    expect(hourlyRateFor({ budget_type: "hourly", budget: 150 }, "INR").rate).toBe(0);
  });

  it("is 0 with a reason when the client bills in another currency", () => {
    const result = hourlyRateFor({ budget_type: "hourly", budget_amount: 40, currency: "USD" }, "INR");
    expect(result.rate).toBe(0);
    expect(result.reason).toMatch(/in USD, but this invoice is in INR/);
  });

  it("is 0 with a reason when the client is not billed by the hour", () => {
    expect(hourlyRateFor({ budget_type: "monthly", budget_amount: 50000 }, "INR").rate).toBe(0);
  });

  it("finds time lines without a rate", () => {
    expect(timeLinesWithoutRate([{ rate: "0", time_log_ids: ["a"] }, { rate: "100", time_log_ids: ["b"] }, { rate: "0" }])).toHaveLength(1);
  });
});

describe("time lines on an invoice", () => {
  it("makes one line per task with the hours as the quantity", () => {
    const lines = timeLines([
      { ...done, id: "a", task_id: "t1", duration_minutes: 90 },
      { ...done, id: "b", task_id: "t1", duration_minutes: 30 },
      { ...done, id: "c", task_id: "t2", duration_minutes: 45 },
    ], { taskMap, rate: 1500 });
    expect(lines).toEqual([
      expect.objectContaining({ description: "Logo design: time worked", unit: "hours", quantity: "2", rate: "1500", time_log_ids: ["a", "b"] }),
      expect.objectContaining({ description: "Website: time worked", quantity: "0.75", time_log_ids: ["c"] }),
    ]);
  });

  it("links new time and releases time whose line was removed from the draft", () => {
    const logs = [
      { ...done, id: "keep", invoice_id: "inv-1" },
      { ...done, id: "removed", invoice_id: "inv-1" },
      { ...done, id: "new" },
      { ...done, id: "elsewhere", invoice_id: "inv-2" },
      { ...done, id: "running", end_time: undefined },
    ];
    const items = [{ time_log_ids: ["keep", "new", "elsewhere", "running"] }];
    expect(timeLinkChanges({ invoiceId: "inv-1", items, logs })).toEqual({ link: ["new"], release: ["removed"] });
  });

  it("saves the links after the invoice is saved, never for a proforma, template or cancelled invoice", async () => {
    const update = vi.fn(async () => ({}));
    const db = { entities: { TimeLog: { list: async () => [{ ...done, id: "a" }, { ...done, id: "b", invoice_id: "inv-1" }], update }, Invoice: { get: async () => null } } };
    await syncInvoicedTime({ id: "inv-1", status: "draft" }, [{ time_log_ids: ["a"] }], { db });
    expect(update).toHaveBeenCalledWith("a", { invoice_id: "inv-1" }, { base: expect.objectContaining({ id: "a" }) });
    expect(update).toHaveBeenCalledWith("b", { invoice_id: undefined }, { base: expect.objectContaining({ id: "b" }) });
    update.mockClear();
    await syncInvoicedTime({ id: "p", invoice_type: "proforma" }, [{ time_log_ids: ["a"] }], { db });
    await syncInvoicedTime({ id: "t", is_template: true }, [{ time_log_ids: ["a"] }], { db });
    await syncInvoicedTime({ id: "c", status: "cancelled" }, [{ time_log_ids: ["a"] }], { db });
    expect(update).not.toHaveBeenCalled();
  });
});

/** A small store like the database: updates go through only if the entry is unchanged since read. */
function fakeDb(logs, invoices = {}) {
  const store = new Map(logs.map((log) => [log.id, { ...log }]));
  return {
    store,
    entities: {
      TimeLog: {
        list: async () => [...store.values()].map((log) => ({ ...log })),
        update: vi.fn(async (id, patch, { base } = {}) => {
          const current = store.get(id);
          if (base && (current.invoice_id || "") !== (base.invoice_id || "")) throw Object.assign(new Error("This was changed by someone else."), { code: "changed_elsewhere" });
          const next = { ...current, ...patch };
          if (patch.invoice_id === undefined) delete next.invoice_id;
          store.set(id, next);
          return next;
        }),
      },
      Invoice: { get: async (id) => invoices[id] || null },
    },
  };
}

describe("the same time is never billed twice", () => {
  it("names the invoice that already has the time, and time marked as already invoiced", async () => {
    const db = fakeDb([{ ...done, id: "a", invoice_id: "inv-9" }, { ...done, id: "b", already_invoiced: true }, { ...done, id: "c" }], { "inv-9": { id: "inv-9", invoice_number: "INV/2026-27/0009" } });
    const problems = await timeProblems({ invoiceId: "inv-1", items: [{ description: "Brand kit", time_log_ids: ["a"] }, { description: "Old work", time_log_ids: ["b", "c"] }], db });
    expect(problems).toEqual([
      expect.objectContaining({ line: 1, description: "Brand kit", reason: "its time is already on invoice INV/2026-27/0009" }),
      expect.objectContaining({ line: 2, reason: "its time is marked as already invoiced" }),
    ]);
  });

  it("two drafts with the same time: the first links it, the second is stopped and told which invoice has it", async () => {
    const db = fakeDb([{ ...done, id: "a" }], { "draft-1": { id: "draft-1", status: "draft" } });
    const lines = [{ description: "Brand kit: time worked", time_log_ids: ["a"] }];
    await syncInvoicedTime({ id: "draft-1", status: "draft" }, lines, { db });
    expect(db.store.get("a").invoice_id).toBe("draft-1");
    const second = syncInvoicedTime({ id: "draft-2", status: "draft" }, lines, { db });
    await expect(second).rejects.toBeInstanceOf(TimeProblemError);
    await expect(syncInvoicedTime({ id: "draft-2", status: "draft" }, lines, { db })).rejects.toThrow(/Item 1 \(“Brand kit: time worked”\): its time is already on another draft invoice/);
    // The first draft keeps it.
    expect(db.store.get("a").invoice_id).toBe("draft-1");
  });

  it("two drafts linking at the same moment: the one that loses is told, nothing is overwritten", async () => {
    const db = fakeDb([{ ...done, id: "a" }]);
    // Draft 1 links the entry after draft 2 read the list but before draft 2 saves.
    const list = db.entities.TimeLog.list;
    db.entities.TimeLog.list = vi.fn(async () => {
      const rows = await list();
      if (db.entities.TimeLog.list.mock.calls.length === 1) db.store.set("a", { ...db.store.get("a"), invoice_id: "draft-1" });
      return rows;
    });
    await expect(syncInvoicedTime({ id: "draft-2", status: "draft" }, [{ time_log_ids: ["a"] }], { db })).rejects.toBeInstanceOf(TimeProblemError);
    expect(db.store.get("a").invoice_id).toBe("draft-1");
  });

  it("a failed link is an error, never silently skipped", async () => {
    const db = fakeDb([{ ...done, id: "a" }]);
    db.entities.TimeLog.update.mockRejectedValueOnce(new Error("permission denied"));
    await expect(syncInvoicedTime({ id: "inv-1", status: "draft" }, [{ time_log_ids: ["a"] }], { db })).rejects.toThrow("permission denied");
  });

  it("a revision may carry the time of the invoice it revises", async () => {
    const db = fakeDb([{ ...done, id: "a", invoice_id: "inv-old" }], { "inv-old": { id: "inv-old", invoice_number: "INV/2026-27/0001" } });
    const lines = [{ time_log_ids: ["a"] }];
    expect(await timeProblems({ invoiceId: "inv-new", revisesInvoiceId: "inv-old", items: lines, db })).toEqual([]);
    await syncInvoicedTime({ id: "inv-new", status: "draft" }, lines, { db, revisesInvoiceId: "inv-old" });
    // It stays on the original until the original is cancelled (the database then moves it).
    expect(db.store.get("a").invoice_id).toBe("inv-old");
    expect(db.entities.TimeLog.update).not.toHaveBeenCalled();
  });
});
