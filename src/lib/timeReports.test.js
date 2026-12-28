import { describe, it, expect } from "vitest";
import {
  NO_CLIENT, clientMonthReport, dailyHourly, entryMethod, rangeDays, scopeFor, splitByClock, tasksByClient, timeByClient,
  timeByStaff, visibleClientReport, whatsappSummary, worthIt,
} from "./timeReports";
import { clientProfit, periodRange, reportInputs } from "./reports";
import { unbilledMinutes } from "./invoicedTime";
import { formatDate } from "./format";
import { finishedAt, finishedStamp } from "./taskFinished";

// India is UTC+5:30: 09:00 IST is 03:30Z.
const ist = (day, time) => new Date(`${day}T${time}:00+05:30`).toISOString();
const range = (from, to) => periodRange("custom", { from, to });

const CLIENTS = [
  { id: "dubai", company_name: "Dubai Gold" },
  { id: "kochi", company_name: "Kochi Foods" },
  { id: "pumpk", company_name: "Pumpk", is_own_company: true },
];
const USERS = [
  { id: "rashid", full_name: "Rashid", role: "admin", status: "active", hourly_rate: 500, currency: "INR" },
  { id: "abhi", full_name: "Abhijith", role: "user", status: "active", hourly_rate: 400, currency: "INR" },
  { id: "old", full_name: "Meera (left)", role: "user", status: "inactive" },
  { id: "cust", full_name: "A customer", role: "customer", status: "active" },
];
const TASKS = [
  { id: "t1", title: "Gold rate poster", client_id: "dubai", assigned_to: "rashid", status: "done", deadline: "2026-12-23", completed_at: ist("2026-12-24", "10:00"), created_date: ist("2026-12-20", "10:00") },
  { id: "t2", title: "Reel edit", client_id: "dubai", assigned_to: "abhi", status: "in_progress", deadline: "2026-12-25", created_date: ist("2026-12-22", "10:00"), description: "Internal: client is slow to pay" },
  { id: "t3", title: "Menu card", client_id: "kochi", assigned_to: "abhi", status: "done", created_date: ist("2026-12-01", "10:00"),
    activity_json: JSON.stringify([{ message: "Moved to review", created_at: ist("2026-12-10", "10:00") }, { message: "Moved to done", created_at: ist("2026-12-11", "18:00") }]) },
  { id: "t4", title: "Old done task", client_id: "kochi", assigned_to: "abhi", status: "done", created_date: ist("2026-12-02", "10:00") },
  { id: "t5", title: "Our website", client_id: "pumpk", assigned_to: "rashid", status: "todo", created_date: ist("2026-12-21", "10:00") },
  { id: "t6", title: "Loose task", assigned_to: "abhi", status: "todo", created_date: ist("2026-12-22", "10:00") },
];
const log = (id, over) => ({ id, is_billable: true, entry_method: "timer", ...over });
const LOGS = [
  log("l1", { task_id: "t1", user_id: "rashid", date: "2026-12-22", start_time: ist("2026-12-22", "09:15"), end_time: ist("2026-12-22", "11:20"), duration_minutes: 125 }),
  log("l2", { task_id: "t2", user_id: "abhi", date: "2026-12-23", start_time: ist("2026-12-23", "23:30"), end_time: ist("2026-12-24", "01:00"), duration_minutes: 90, invoice_id: "inv1" }),
  log("l3", { task_id: "t3", user_id: "abhi", date: "2026-12-24", start_time: ist("2026-12-24", "10:00"), end_time: ist("2026-12-24", "10:45"), duration_minutes: 45, entry_method: "manual" }),
  log("l4", { task_id: "t5", user_id: "rashid", date: "2026-12-24", start_time: ist("2026-12-24", "14:00"), end_time: ist("2026-12-24", "15:00"), duration_minutes: 60 }),
  log("l5", { task_id: "t6", user_id: "abhi", date: "2026-12-25", start_time: ist("2026-12-25", "09:00"), end_time: ist("2026-12-25", "09:30"), duration_minutes: 30 }),
  log("l6", { task_id: "gone", user_id: "old", date: "2026-12-26", start_time: ist("2026-12-26", "08:00"), end_time: ist("2026-12-26", "08:40"), duration_minutes: 40 }),
  log("l7", { task_id: "t1", user_id: "rashid", date: "2026-12-26", start_time: ist("2026-12-26", "06:00"), end_time: ist("2026-12-26", "19:00"), duration_minutes: 780, is_billable: false }),
  // Running: left out, and counted as left out.
  log("l8", { task_id: "t1", user_id: "abhi", date: "2026-12-27", start_time: ist("2026-12-27", "09:00") }),
  // Outside the dates.
  log("l9", { task_id: "t1", user_id: "rashid", date: "2026-12-28", start_time: ist("2026-12-28", "09:00"), end_time: ist("2026-12-28", "10:00"), duration_minutes: 60 }),
];
const DATA = { timeLogs: LOGS, tasks: TASKS, users: USERS, clients: CLIENTS, projects: [] };
const WEEK = range("2026-12-22", "2026-12-27");
const TODAY = "2026-12-29";

describe("Time by client", () => {
  const report = timeByClient(DATA, WEEK);
  const group = (name) => report.groups.find((item) => item.name.startsWith(name));

  it("totals, billable, invoiced, not invoiced yet, tasks and hours per person", () => {
    expect(group("Dubai Gold")).toMatchObject({ minutes: 125 + 90 + 780, billable: 215, invoiced: 90, notInvoiced: 125, taskCount: 2 });
    expect(group("Dubai Gold").people).toEqual([
      expect.objectContaining({ name: "Rashid", minutes: 905 }),
      expect.objectContaining({ name: "Abhijith", minutes: 90 }),
    ]);
  });

  it("each task, then each entry with date, start, end, hours, person and note", () => {
    const poster = group("Dubai Gold").tasks.find((task) => task.title === "Gold rate poster");
    expect(poster.entries.map((entry) => [entry.day, entry.minutes, entry.person])).toEqual([["2026-12-22", 125, "Rashid"], ["2026-12-26", 780, "Rashid"]]);
    const rows = report.sections[1].rows.filter((row) => row.task === "Gold rate poster");
    expect(rows[0]).toMatchObject({ date: "2026-12-22", start: "09:15", end: "11:20", hours: 125, person: "Rashid", how: "Timer" });
  });

  it("our own company is its own row, never invoiced; No client is shown, not hidden; deleted tasks still count", () => {
    expect(group("Our own company (Pumpk)")).toMatchObject({ kind: "own", minutes: 60, notInvoiced: 0 });
    const none = group("No client");
    expect(none).toMatchObject({ kind: "none", minutes: 70 });
    expect(none.tasks.map((task) => task.title).sort()).toEqual(["Deleted task", "Loose task"]);
    expect(report.groups.map((item) => item.kind)).toEqual(["client", "client", "own", "none"]);
    expect(report.noClient.map((entry) => entry.id).sort()).toEqual(["l5", "l6"]);
  });

  it("leaves out running timers and says how many; warns about entries over 12 hours with an edit link", () => {
    expect(report.running).toBe(1);
    expect(report.checks).toEqual([expect.objectContaining({ id: "l7", minutes: 780, to: "/time?edit=l7" })]);
    expect(report.sections[0].note).toMatch(/1 running timer is left out/);
    expect(report.sections[0].note).toMatch(/1 entry is over 12 hours/);
  });

  it("the total is what Time Tracking adds up for the same dates, and Not invoiced yet is the Dashboard's Unbilled hours", () => {
    const sameDates = LOGS.filter((item) => item.date >= WEEK.from && item.date <= WEEK.to);
    // Time Tracking adds duration_minutes of every entry (a running one has none).
    expect(report.total.minutes).toBe(sameDates.reduce((total, item) => total + (item.duration_minutes || 0), 0));
    const look = { taskMap: Object.fromEntries(TASKS.map((task) => [task.id, task])), projectMap: {}, clientMap: Object.fromEntries(CLIENTS.map((c) => [c.id, c])) };
    expect(report.total.notInvoiced).toBe(unbilledMinutes(sameDates, look));
  });

  it("filters: client, No client, staff, billable", () => {
    expect(timeByClient(DATA, WEEK, { clientId: "kochi" }).total.minutes).toBe(45);
    expect(timeByClient(DATA, WEEK, { clientId: NO_CLIENT }).total.minutes).toBe(70);
    expect(timeByClient(DATA, WEEK, { userId: "abhi" }).total.minutes).toBe(90 + 45 + 30);
    expect(timeByClient(DATA, WEEK, { billable: "no" }).total.minutes).toBe(780);
  });

  it("empty dates give an empty report, not an error", () => {
    const empty = timeByClient(DATA, range("2027-03-01", "2027-03-31"));
    expect(empty.groups).toEqual([]);
    expect(empty.total.minutes).toBe(0);
  });
});

describe("Time by staff", () => {
  const report = timeByStaff(DATA, WEEK, {}, { today: TODAY });
  it("hours per day with clients and tasks; working days with no time (Monday to Saturday)", () => {
    const abhi = report.people.find((person) => person.name === "Abhijith");
    expect(abhi.days.map((day) => [day.day, day.minutes])).toEqual([["2026-12-23", 90], ["2026-12-24", 45], ["2026-12-25", 30]]);
    expect(abhi.days[0].clients).toEqual(["Dubai Gold"]);
    // 22 Dec is a Tuesday... 26 Dec Saturday; 27 Dec is a Sunday, so not a working day.
    expect(abhi.emptyDays).toEqual(["2026-12-22", "2026-12-26"]);
  });
  it("people who left keep their name and their time; customers are never listed", () => {
    const left = report.people.find((person) => person.userId === "old");
    expect(left).toMatchObject({ name: "Meera (left)", left: true, minutes: 40 });
    expect(report.people.some((person) => person.userId === "cust")).toBe(false);
  });
  it("never lists days still to come", () => {
    expect(rangeDays(range("2026-12-28", "2027-01-03"), TODAY)).toEqual(["2026-12-28", "2026-12-29"]);
  });
});

describe("Tasks by client", () => {
  const report = tasksByClient(DATA, range("2026-12-01", "2026-12-31"), {}, { today: TODAY });
  const group = (name) => report.groups.find((item) => item.name.startsWith(name));
  it("created, finished, still open, overdue, finished late, average hours per finished task", () => {
    // t1 finished 24 Dec, due 23 Dec: late. Its hours: all its time (125 + 780 + 60 outside the week).
    expect(group("Dubai Gold")).toMatchObject({ created: 2, finished: 1, open: 1, overdue: 1, late: 1, averageMinutes: 965 });
  });
  it("a finished date from the task's history counts; one never saved is Not recorded and never guessed", () => {
    const kochi = report.sections[1].rows.filter((row) => row.client === "Kochi Foods");
    expect(kochi.find((row) => row.task === "Menu card").finished).toBe(formatDate("2026-12-11"));
    expect(kochi.find((row) => row.task === "Old done task").finished).toBe("Not recorded");
    expect(group("Kochi Foods")).toMatchObject({ finished: 1, late: 0, notRecorded: 1 });
  });
  it("staff see only their own tasks", () => {
    const mine = tasksByClient(scopeFor(DATA, { id: "abhi", role: "user" }), range("2026-12-01", "2026-12-31"), {}, { today: TODAY });
    expect(mine.groups.flatMap((g) => g.tasks.map((row) => row.task.id)).sort()).toEqual(["t2", "t3", "t4", "t6"]);
  });
});

describe("finished dates", () => {
  const at = new Date("2026-12-29T05:00:00Z");
  it("set when a task becomes Done, cleared when reopened; an old Done task edited today is not given today", () => {
    expect(finishedStamp({ status: "review" }, { status: "done" }, at)).toEqual({ completed_at: at.toISOString() });
    expect(finishedStamp({ status: "done", completed_at: "x" }, { status: "todo", completed_at: "x" }, at)).toEqual({ completed_at: null });
    expect(finishedStamp({ status: "done" }, { status: "done", title: "renamed" }, at)).toEqual({});
    expect(finishedStamp(null, { status: "done" }, at)).toEqual({ completed_at: at.toISOString() });
  });
  it("only a last move to done counts from the history", () => {
    expect(finishedAt({ status: "done", activity_json: [{ message: "Moved to done", created_at: "a" }, { message: "Moved to review", created_at: "b" }] })).toEqual({ at: "", source: "" });
    expect(finishedAt({ status: "todo", completed_at: "a" })).toEqual({ at: "", source: "" });
  });
});

describe("Daily and hourly", () => {
  it("splits an entry at midnight and at each hour, and the pieces add up to the entry", () => {
    const pieces = splitByClock({ start: ist("2026-12-23", "23:30"), minutes: 90 }, "Asia/Kolkata");
    expect(pieces).toEqual([{ day: "2026-12-23", hour: 23, minutes: 30 }, { day: "2026-12-24", hour: 0, minutes: 60 }]);
    const odd = splitByClock({ start: ist("2026-12-24", "10:20"), minutes: 125 }, "Asia/Kolkata");
    expect(odd.map((piece) => piece.minutes)).toEqual([40, 60, 25]);
  });
  it("31 December into 1 January, and the end of February", () => {
    expect(splitByClock({ start: ist("2026-12-31", "23:00"), minutes: 120 }, "Asia/Kolkata").map((piece) => piece.day)).toEqual(["2026-12-31", "2027-01-01"]);
    expect(splitByClock({ start: ist("2027-02-28", "23:45"), minutes: 30 }, "Asia/Kolkata").map((piece) => piece.day)).toEqual(["2027-02-28", "2027-03-01"]);
    expect(rangeDays(periodRange("month", { today: "2027-02-10" }), "2027-03-05").at(-1)).toBe("2027-02-28");
  });
  it("hours per day and by time of day; typed-in entries are marked; time past the period is noted", () => {
    const report = dailyHourly(DATA, range("2026-12-22", "2026-12-23"), {}, { today: TODAY, timezone: "Asia/Kolkata" });
    expect(report.days).toEqual([{ day: "2026-12-22", minutes: 125, manual: 0 }, { day: "2026-12-23", minutes: 30, manual: 0 }]);
    expect(report.outside).toBe(60);
    expect(report.total).toBe(215);
    expect(report.hours[23].minutes).toBe(30);
    const typed = dailyHourly(DATA, range("2026-12-24", "2026-12-24"), { userId: "abhi" }, { today: TODAY, timezone: "Asia/Kolkata" });
    expect(typed.manualMinutes).toBe(45);
    expect(typed.hours[10]).toMatchObject({ minutes: 45, manual: 45 });
  });
  it("old entries: a start on the whole minute is probably typed in", () => {
    expect(entryMethod({ start_time: "2026-12-24T04:30:00.000Z" })).toBe("probably_manual");
    expect(entryMethod({ start_time: "2026-12-24T04:30:17.412Z" })).toBe("timer");
    expect(entryMethod({ entry_method: "manual", start_time: "2026-12-24T04:30:17.412Z" })).toBe("manual");
  });
});

describe("Worth it?", () => {
  it("uses the Client profit report's own figures", () => {
    const money = { ...DATA, incomeEntries: [{ id: "i1", client_id: "dubai", amount: 10000, date_received: "2026-12-24", currency: "INR" }], invoices: [], expenses: [] };
    const inputs = reportInputs(money);
    const worth = worthIt(inputs, WEEK);
    const profit = clientProfit(inputs, WEEK).sections[0].rows;
    const dubai = worth.sections[0].rows.find((row) => row.client === "Dubai Gold");
    const same = profit.find((row) => row.client === "Dubai Gold");
    expect(dubai.fee.value).toBe(same.income.value);
    expect(dubai.staff.value).toBe(same.staff.value);
    expect(dubai.profit.value).toBe(same.profit.value);
    expect(dubai.hours).toBe(995);
    expect(dubai.rate).toBeCloseTo(10000 / (995 / 60), 2);
  });
  it("our own company is kept apart from the clients, in both reports, and the totals are the same", () => {
    const money = { ...DATA, incomeEntries: [{ id: "i1", client_id: "dubai", amount: 10000, date_received: "2026-12-24", currency: "INR" }], invoices: [], expenses: [] };
    const inputs = reportInputs(money);
    const profit = clientProfit(inputs, WEEK);
    const clients = profit.sections.find((section) => section.key === "clients");
    const own = profit.sections.find((section) => section.key === "own");
    expect(clients.rows.map((row) => row.client)).not.toContain("Pumpk");
    expect(own.title).toBe("Our own company");
    expect(own.rows.map((row) => row.client)).toEqual(["Pumpk"]);
    const worth = worthIt(inputs, WEEK);
    expect(worth.sections[0].rows.map((row) => row.client)).not.toContain("Pumpk");
    const ownWorth = worth.sections.find((section) => section.title === "Our own company");
    expect(ownWorth.rows[0]).toMatchObject({ client: "Pumpk", hours: own.rows[0].minutes });
    // Moving the row changes no figure: every staff cost and fee is still counted once.
    const sum = (rows, key) => rows.reduce((total, row) => total + row[key].value, 0);
    const allProfit = [...clients.rows, ...own.rows];
    const allWorth = [...worth.sections[0].rows, ...ownWorth.rows];
    expect(sum(allWorth, "staff")).toBeCloseTo(sum(allProfit, "staff"), 2);
    expect(sum(allWorth, "fee")).toBe(10000);
    // The client filter still finds it.
    expect(worthIt(inputs, WEEK, { clientId: "pumpk" }).sections.find((section) => section.title === "Our own company").rows).toHaveLength(1);
    expect(worthIt(inputs, WEEK, { clientId: "dubai" }).sections.some((section) => section.title === "Our own company")).toBe(false);
  });
});

describe("staff see only their own time", () => {
  it("no one else's time, no other people, and no money lists", () => {
    const mine = scopeFor({ ...DATA, invoices: [{ id: "x" }], incomeEntries: [{ id: "y" }] }, { id: "abhi", role: "user" });
    expect(mine.timeLogs.every((item) => item.user_id === "abhi")).toBe(true);
    expect(mine.users.map((person) => person.id)).toEqual(["abhi"]);
    expect(mine.invoices).toEqual([]);
    expect(mine.incomeEntries).toEqual([]);
    const report = timeByClient(mine, WEEK);
    // Still finds the client of tasks not assigned to them.
    expect(report.groups.find((group) => group.name === "Dubai Gold").minutes).toBe(90);
    expect(whatsappSummary(report, WEEK)).not.toMatch(/₹|INR|rate|cost|profit/i);
  });
});

describe("the monthly client report", () => {
  const data = {
    ...DATA,
    posts: [
      { id: "p1", client_id: "dubai", title: "Gold offer", platform: "instagram_post", published_at: ist("2026-12-24", "18:00") },
      { id: "p2", client_id: "kochi", title: "Other client's post", published_at: ist("2026-12-24", "18:00") },
      { id: "p3", client_id: "dubai", title: "Not yet published" },
    ],
  };
  it("tasks done, posts published, hours by task and total; no other client, no staff names unless asked", () => {
    const report = clientMonthReport(data, "dubai", "2026-12");
    expect(report.tasksDone.map((task) => task.title)).toEqual(["Gold rate poster"]);
    expect(report.posts.map((post) => post.title)).toEqual(["Gold offer"]);
    expect(report.hours).toEqual([
      { id: "hours-t1", title: "Gold rate poster", minutes: 965 },
      { id: "hours-t2", title: "Reel edit", minutes: 90 },
    ]);
    const text = JSON.stringify(report);
    expect(text).not.toMatch(/Kochi|Other client|Internal|slow to pay|Rashid|Abhijith|rate"|cost|profit/i);
    expect(clientMonthReport(data, "dubai", "2026-12", { showStaff: true }).hours[0].staff).toBe("Rashid 16h 5m");
  });
  it("hidden lines are left out, and the total is of what is left", () => {
    const report = clientMonthReport(data, "dubai", "2026-12");
    const shown = visibleClientReport(report, new Set(["hours-t1", "post-p1"]));
    expect(shown.posts).toEqual([]);
    expect(shown.totalMinutes).toBe(90);
  });
});
