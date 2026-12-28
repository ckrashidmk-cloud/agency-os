import { describe, it, expect, vi } from "vitest";
import {
  clientOfTime, hourlyRateFor, isUnbilledTime, needsTimeCheck, syncInvoicedTime, timeLines,
  timeLinesWithoutRate, timeLinkChanges, unbilledMinutes, unbilledTimeFor,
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
    expect(hourlyRateFor({ budget_type: "hourly", budget: 1500, currency: "INR" }, "INR")).toEqual({ rate: 1500, reason: "" });
  });

  it("is 0 with a reason when the client bills in another currency", () => {
    const result = hourlyRateFor({ budget_type: "hourly", budget: 40, currency: "USD" }, "INR");
    expect(result.rate).toBe(0);
    expect(result.reason).toMatch(/in USD, but this invoice is in INR/);
  });

  it("is 0 with a reason when the client is not billed by the hour", () => {
    expect(hourlyRateFor({ budget_type: "monthly", budget: 50000 }, "INR").rate).toBe(0);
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
    const db = { entities: { TimeLog: { list: async () => [{ ...done, id: "a" }, { ...done, id: "b", invoice_id: "inv-1" }], update } } };
    await syncInvoicedTime({ id: "inv-1", status: "draft" }, [{ time_log_ids: ["a"] }], { db });
    expect(update).toHaveBeenCalledWith("a", { invoice_id: "inv-1" });
    expect(update).toHaveBeenCalledWith("b", { invoice_id: undefined });
    update.mockClear();
    await syncInvoicedTime({ id: "p", invoice_type: "proforma" }, [{ time_log_ids: ["a"] }], { db });
    await syncInvoicedTime({ id: "t", is_template: true }, [{ time_log_ids: ["a"] }], { db });
    await syncInvoicedTime({ id: "c", status: "cancelled" }, [{ time_log_ids: ["a"] }], { db });
    expect(update).not.toHaveBeenCalled();
  });
});
