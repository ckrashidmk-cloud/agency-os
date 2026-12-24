import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addDaysISO, addMonthsISO, dateInTimezone, isBeforeToday, monthISO, todayISO } from "@/lib/format";
import { localDateString, maxIncomeDate } from "@/lib/income";
import { isOverdueTask, needsAttention } from "@/lib/attention";
import { addDays } from "@/lib/proposals";
import { monthOf } from "@/lib/monthlyTotals";

// 00:51 and 05:29 on 24 December in India are still 23 December in UTC.
const IST_0051 = new Date("2026-12-23T19:21:00Z");
const IST_0529 = new Date("2026-12-23T23:59:00Z");

describe("today in the workspace timezone", () => {
  beforeEach(() => { window.__AGENCY_OS_SETTINGS__ = { timezone: "Asia/Kolkata" }; });
  afterEach(() => { vi.useRealTimers(); delete window.__AGENCY_OS_SETTINGS__; });

  it.each([["00:51", IST_0051], ["05:29", IST_0529]])("at %s IST it is already the 24th", (_label, instant) => {
    vi.useFakeTimers();
    vi.setSystemTime(instant);
    expect(instant.toISOString().slice(0, 10)).toBe("2026-12-23");
    expect(todayISO()).toBe("2026-12-24");
    expect(localDateString()).toBe("2026-12-24");
    expect(maxIncomeDate()).toBe("2026-12-25");
  });

  it("defaults to Asia/Kolkata when no timezone is set, and falls back to it when one is invalid", () => {
    window.__AGENCY_OS_SETTINGS__ = {};
    expect(todayISO(IST_0051)).toBe("2026-12-24");
    window.__AGENCY_OS_SETTINGS__ = { timezone: "Not/AZone" };
    expect(todayISO(IST_0051)).toBe("2026-12-24");
  });

  it("follows another workspace timezone", () => {
    window.__AGENCY_OS_SETTINGS__ = { timezone: "Asia/Dubai" };
    // 23:21 in Dubai.
    expect(todayISO(IST_0051)).toBe("2026-12-23");
    expect(dateInTimezone(IST_0051, "Asia/Kolkata")).toBe("2026-12-24");
  });

  it("starts a new month at midnight in the workspace", () => {
    // 00:30 IST on 1 January 2027.
    expect(monthISO(new Date("2026-12-31T19:00:00Z"))).toBe("2027-01");
    expect(monthOf("2026-12-31T19:00:00Z")).toBe("2027-01");
    // A plain date keeps its own month.
    expect(monthOf("2026-12-31")).toBe("2026-12");
  });

  it("counts a task due yesterday as overdue just after midnight IST", () => {
    vi.useFakeTimers();
    vi.setSystemTime(IST_0051);
    expect(isOverdueTask({ deadline: "2026-12-23", status: "todo" })).toBe(true);
    expect(isOverdueTask({ deadline: "2026-12-24", status: "todo" })).toBe(false);
    expect(isOverdueTask({ deadline: "2026-12-23", status: "done" })).toBe(false);
    const { items } = needsAttention({ isAdmin: true, userId: "a", lists: { tasks: [{ id: "t", deadline: "2026-12-23", status: "todo" }], posts: [], timeLogs: [], invitations: [], proposals: [] }, now: IST_0051 });
    expect(items.find((item) => item.key === "overdue")?.count).toBe(1);
  });

  it("moves dates and months by whole days and months", () => {
    expect(addDaysISO("2026-12-24", 15)).toBe("2027-01-08");
    expect(addDaysISO("2027-03-01", -1)).toBe("2027-02-28");
    expect(addDays("2026-12-24", 15)).toBe("2027-01-08");
    expect(addMonthsISO("2026-12", 1)).toBe("2027-01");
    expect(addMonthsISO("2027-01", -5)).toBe("2026-08");
    expect(isBeforeToday("2026-12-23", "2026-12-24")).toBe(true);
    expect(isBeforeToday("2026-12-24T10:00:00Z", "2026-12-24")).toBe(false);
    expect(isBeforeToday("", "2026-12-24")).toBe(false);
  });
});
