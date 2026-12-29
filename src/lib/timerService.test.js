import { describe, it, expect, beforeEach } from "vitest";
import { findOverlap, overlapMessage, timerError } from "./timerService";

const ist = (day, time) => new Date(`${day}T${time}:00+05:30`).toISOString();
const entry = (id, user, from, to, task = "t1") => ({ id, user_id: user, task_id: task, start_time: from, end_time: to });

beforeEach(() => { window.__AGENCY_OS_SETTINGS__ = { timezone: "Asia/Kolkata" }; });

describe("no overlapping time", () => {
  const LOGS = [
    entry("a", "abhi", ist("2026-12-24", "10:00"), ist("2026-12-24", "12:00")),
    entry("night", "abhi", ist("2026-12-22", "23:00"), ist("2026-12-23", "01:00")),
    { id: "old", user_id: "abhi", task_id: "t1", date: "2026-12-24", duration_minutes: 120 },
    entry("ravi", "ravi", ist("2026-12-24", "10:00"), ist("2026-12-24", "12:00")),
  ];

  it("refuses a time inside, around or across another entry of the same person", () => {
    expect(findOverlap(LOGS, entry("n", "abhi", ist("2026-12-24", "11:00"), ist("2026-12-24", "11:30")))?.id).toBe("a");
    expect(findOverlap(LOGS, entry("n", "abhi", ist("2026-12-24", "09:00"), ist("2026-12-24", "13:00")))?.id).toBe("a");
    expect(findOverlap(LOGS, entry("n", "abhi", ist("2026-12-24", "11:59"), ist("2026-12-24", "12:30")))?.id).toBe("a");
  });

  it("allows one entry to start in the same minute another ends, even with seconds", () => {
    const at = new Date(new Date(ist("2026-12-24", "12:00")).getTime() + 40000).toISOString();
    expect(findOverlap(LOGS, entry("n", "abhi", at, ist("2026-12-24", "13:00")))).toBeNull();
    expect(findOverlap(LOGS, entry("n", "abhi", ist("2026-12-24", "09:00"), ist("2026-12-24", "10:00")))).toBeNull();
  });

  it("a running timer is still going; another person's time and entries with no start never clash", () => {
    const running = [...LOGS, { id: "run", user_id: "abhi", task_id: "t2", start_time: ist("2026-12-24", "15:00") }];
    expect(findOverlap(running, entry("n", "abhi", ist("2026-12-24", "16:00"), ist("2026-12-24", "16:30")))?.id).toBe("run");
    expect(findOverlap(LOGS, entry("n", "ravi2", ist("2026-12-24", "10:30"), ist("2026-12-24", "11:00")))).toBeNull();
    expect(findOverlap(LOGS.filter((log) => log.id !== "a"), entry("n", "abhi", ist("2026-12-24", "10:30"), ist("2026-12-24", "11:00")))).toBeNull();
  });

  it("an entry that fills no whole minute blocks nothing (a fast-clock timer stopped at its start)", () => {
    const blip = entry("blip", "abhi", ist("2026-12-24", "15:04"), ist("2026-12-24", "15:04"));
    expect(findOverlap([blip], { id: "n", user_id: "abhi", start_time: ist("2026-12-24", "15:00") })).toBeNull();
  });

  it("the entry being edited never clashes with itself", () => {
    expect(findOverlap(LOGS, entry("a", "abhi", ist("2026-12-24", "10:00"), ist("2026-12-24", "12:30")))).toBeNull();
  });

  it("midnight: 23:00 to 01:00 clashes with 00:30, and the message names the other day", () => {
    const clash = findOverlap(LOGS, entry("n", "abhi", ist("2026-12-23", "00:30"), ist("2026-12-23", "00:45")));
    expect(clash?.id).toBe("night");
    expect(overlapMessage(clash, { near: ist("2026-12-23", "00:30"), person: "Abhijith", taskTitle: "Dubai visiting card" }))
      .toBe("Abhijith already has 23:00 to 01:00 on 22 Dec 2026 on Dubai visiting card.");
  });

  it("says who has which time, as the database does", () => {
    expect(overlapMessage(LOGS[0], { near: LOGS[0].start_time, person: "Abhijith", taskTitle: "Dubai visiting card" })).toBe("Abhijith already has 10:00 to 12:00 on Dubai visiting card.");
    expect(overlapMessage({ start_time: ist("2026-12-24", "15:00") }, { near: ist("2026-12-24", "16:00"), you: true, taskTitle: "Logo" })).toBe("You already have a timer running since 15:00 on Logo.");
  });
});

describe("what a refused save means", () => {
  it("a timer already running (another device or a double click)", () => {
    expect(timerError({ code: "23505", hint: "timer_running", details: "running:abc", message: "You already have a timer running since 10:00 on Logo." })).toEqual({ kind: "running", id: "abc", message: "You already have a timer running since 10:00 on Logo." });
    expect(timerError({ code: "23505", message: 'duplicate key value violates unique constraint "agency_records_one_running_timer"' })?.kind).toBe("running");
  });
  it("an overlap, a timer already stopped, and anything else", () => {
    expect(timerError({ code: "23P01", hint: "time_overlap", details: "overlap:x1", message: "Abhijith already has 10:00 to 12:00 on Logo." })).toMatchObject({ kind: "overlap", id: "x1" });
    expect(timerError({ code: "55000", hint: "timer_not_running" })?.kind).toBe("stopped");
    expect(timerError(new Error("Network down"))).toBeNull();
  });
});
