import { describe, it, expect, beforeEach } from "vitest";
import { durationEdit, keepGoing, runningMinutes, shouldAskStillWorking, stopWithRealTime } from "./forgottenTimer";

const now = new Date("2026-12-29T18:00:00Z");
const hoursAgo = (h) => new Date(now.getTime() - h * 3600000).toISOString();
const timer = (h, extra = {}) => ({ id: "run", start_time: hoursAgo(h), ...extra });

beforeEach(() => window.sessionStorage.clear());

describe("Are you still working?", () => {
  it("asks after 8 hours, not before", () => {
    expect(shouldAskStillWorking(timer(7.9), now)).toBe(false);
    expect(shouldAskStillWorking(timer(8), now)).toBe(true);
    expect(shouldAskStillWorking({ ...timer(9), end_time: now.toISOString() }, now)).toBe(false);
  });

  it("Keep going is remembered for this visit only; a new visit asks again", () => {
    keepGoing("run");
    expect(shouldAskStillWorking(timer(9), now)).toBe(false);
    window.sessionStorage.clear(); // the app opened again
    expect(shouldAskStillWorking(timer(9), now)).toBe(true);
  });
});

describe("stopping with the real time", () => {
  it("by end time: the hours come from the start and that end; the time the timer ran is noted", () => {
    const { patch } = stopWithRealTime(timer(10), { end: new Date(hoursAgo(4)) }, now);
    expect(patch).toEqual({ end_time: hoursAgo(4), duration_minutes: 360, timer_note: "The timer ran 10h; 6h entered as the real time." });
  });

  it("by hours: the end time is the start plus those hours", () => {
    const { patch } = stopWithRealTime(timer(10), { minutes: 450 }, now);
    expect(patch.duration_minutes).toBe(450);
    expect(patch.end_time).toBe(new Date(new Date(hoursAgo(10)).getTime() + 450 * 60000).toISOString());
  });

  it("refuses an end before the start, in the future, 0 hours, or more than the timer ran", () => {
    expect(stopWithRealTime(timer(10), { end: new Date(hoursAgo(11)) }, now).error).toMatch(/after the start/);
    expect(stopWithRealTime(timer(10), { end: new Date(now.getTime() + 60000) }, now).error).toMatch(/future/);
    expect(stopWithRealTime(timer(10), { end: new Date(NaN) }, now).error).toMatch(/Enter the real end time/);
    expect(stopWithRealTime(timer(10), { minutes: 0 }, now).error).toMatch(/Enter the hours/);
    expect(stopWithRealTime(timer(10), { minutes: 11 * 60 }, now).error).toMatch(/more than the timer ran \(10h\)/);
  });

  it("is a running count in whole minutes", () => {
    expect(runningMinutes(timer(8.5), now)).toBe(510);
  });
});

describe("an admin changes the hours", () => {
  const done = { id: "l1", start_time: hoursAgo(10), end_time: hoursAgo(1), duration_minutes: 540 };

  it("keeps the old value and the reason", () => {
    const result = durationEdit(done, { minutes: 300, reason: " Timer left on over lunch ", by: "Asha" }, now);
    expect(result.patch).toEqual({ duration_minutes: 300 });
    expect(result.entry).toEqual({ at: now.toISOString(), by: "Asha", from_minutes: 540, to_minutes: 300, reason: "Timer left on over lunch" });
  });

  it("needs a reason and a real change, and refuses running or invoiced time", () => {
    expect(durationEdit(done, { minutes: 300, reason: "" }).error).toMatch(/reason/);
    expect(durationEdit(done, { minutes: 0, reason: "x" }).error).toMatch(/more than 0/);
    expect(durationEdit(done, { minutes: 540, reason: "x" }).error).toMatch(/same/);
    expect(durationEdit({ ...done, end_time: undefined }, { minutes: 300, reason: "x" }).error).toMatch(/Stop the timer/);
    expect(durationEdit({ ...done, invoice_id: "inv-1" }, { minutes: 300, reason: "x" }).error).toMatch(/invoiced/);
    expect(durationEdit({ ...done, already_invoiced: true }, { minutes: 300, reason: "x" }).error).toMatch(/invoiced/);
  });
});
