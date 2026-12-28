import { describe, it, expect } from "vitest";
import {
  entryChanges, entryForm, entryPatch, entryProblem, historyEntry, keepUnchangedTimes,
  needsReason, withHoursChanged, withTimesChanged, describeHistory,
} from "./timeEntry";

const NOW = new Date("2026-12-28T18:00:00");
const form = (changes = {}) => ({ task_id: "t1", user_id: "u1", date: "2026-12-27", start: "09:00", end: "10:30", hours: "1", minutes: "30", billable: true, description: "", ...changes });

describe("start, end and hours always match", () => {
  it("changing the start or end works out the hours", () => {
    expect(withTimesChanged(form({ end: "12:15" }))).toMatchObject({ hours: "3", minutes: "15" });
    expect(withTimesChanged(form({ start: "10:00" }))).toMatchObject({ hours: "0", minutes: "30" });
  });

  it("changing the hours moves the end time, past midnight if needed", () => {
    expect(withHoursChanged(form({ hours: "4", minutes: "0" }))).toMatchObject({ end: "13:00" });
    expect(withHoursChanged(form({ start: "22:00", hours: "3", minutes: "0" }))).toMatchObject({ end: "01:00" });
  });

  it("an end before the start is refused, not turned into negative hours", () => {
    const next = withTimesChanged(form({ end: "08:00" }));
    expect(entryProblem(next, NOW)).toBe("The end time is before the start.");
  });

  it("the saved patch keeps start, end and hours in step", () => {
    const patch = entryPatch(form({ hours: "2", minutes: "0" }));
    expect(patch.duration_minutes).toBe(120);
    expect(new Date(patch.end_time) - new Date(patch.start_time)).toBe(120 * 60000);
  });
});

describe("what is refused", () => {
  it("0 hours, a future date, an end in the future, more than 24 hours, and a missing task or person", () => {
    expect(entryProblem(form({ hours: "0", minutes: "0" }), NOW)).toBe("Enter more than 0 minutes.");
    expect(entryProblem(form({ date: "2026-12-29" }), NOW)).toBe("The date cannot be in the future.");
    expect(entryProblem(form({ date: "2026-12-28", start: "17:30", hours: "1", minutes: "0" }), NOW)).toBe("The end time cannot be in the future.");
    expect(entryProblem(form({ hours: "24", minutes: "1" }), NOW)).toMatch(/at most 24 hours/);
    expect(entryProblem(form({ task_id: "" }), NOW)).toBe("Choose a task.");
    expect(entryProblem(form({ user_id: "" }), NOW)).toBe("Choose the staff member.");
    expect(entryProblem(form({ hours: "24", minutes: "0" }), NOW)).toBe("");
  });
});

describe("what changed, and when a reason is needed", () => {
  // A timer entry: its times have seconds.
  const log = { id: "l1", task_id: "t1", user_id: "u1", date: "2026-12-27", start_time: new Date("2026-12-27T09:00:41").toISOString(), end_time: new Date("2026-12-27T10:30:12").toISOString(), duration_minutes: 90, is_billable: true, description: "Logo" };

  it("opening and saving without changes changes nothing, seconds included", () => {
    const patch = keepUnchangedTimes(log, entryPatch(entryForm(log)));
    expect(entryChanges(log, patch)).toEqual([]);
    expect(patch.start_time).toBe(log.start_time);
  });

  it("a note or billable change needs no reason; hours, date, task or staff member do", () => {
    const note = entryChanges(log, keepUnchangedTimes(log, entryPatch({ ...entryForm(log), description: "Logo v2", billable: false })));
    expect(note.map((change) => change.field)).toEqual(["is_billable", "description"]);
    expect(needsReason(note)).toBe(false);
    for (const changes of [{ hours: "2", minutes: "0" }, { date: "2026-12-26" }, { task_id: "t2" }, { user_id: "u2" }]) {
      const next = { ...entryForm(log), ...changes };
      expect(needsReason(entryChanges(log, keepUnchangedTimes(log, entryPatch(changes.hours ? withHoursChanged(next) : next))))).toBe(true);
    }
  });

  it("the history keeps who, when, the old and new values and the reason", () => {
    const patch = keepUnchangedTimes(log, entryPatch(withHoursChanged({ ...entryForm(log), hours: "2", minutes: "0", task_id: "t2" })));
    const entry = historyEntry(log, entryChanges(log, patch), { reason: " Wrong task ", by: "Asha" }, NOW);
    expect(entry).toMatchObject({ at: NOW.toISOString(), by: "Asha", reason: "Wrong task", from_minutes: 90, to_minutes: 120 });
    expect(entry.changes).toEqual(expect.arrayContaining([{ field: "task_id", from: "t1", to: "t2" }, { field: "duration_minutes", from: 90, to: 120 }]));
    expect(describeHistory(entry, { taskName: (id) => ({ t1: "Logo", t2: "Website" })[id] })).toBe("Task Logo → Website, hours 1h 30m → 2h: Wrong task");
  });

  it("reads the earlier Change hours history too", () => {
    expect(describeHistory({ from_minutes: 60, to_minutes: 120, reason: "Forgot the timer" })).toBe("Hours 1h → 2h: Forgot the timer");
  });
});
