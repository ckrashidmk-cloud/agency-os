// Time and task reports: time by client, time by staff, tasks by client, the daily
// and hourly view, "Worth it?" and the monthly client report.
//
// Every figure comes from the rules the other pages use, so the numbers match:
//   which entries count   finishedLogs(), logDay()       (Reports, Time Tracking's dates)
//   an entry's client     taskClientId()                 (Tasks, Time Tracking)
//   invoiced / not yet    isInvoicedTime(), isUnbilledTime() (Invoices, Dashboard)
//   our own company       isOwnCompany()                  (Dashboard leaves it out of Unbilled hours)
//   money (Worth it?)     clientProfit()                  (the Client profit report)
//   finished date         finishedAt()                    (never guessed)
// Time is added up in whole minutes and shown as "7h 52m"; nothing is rounded until it is shown.
//
// Each report is { id, title, sections } like the money reports (so the same PDF and
// Excel code prints it), plus the details the page shows. A "duration" column holds minutes.
import { addDaysISO, addMonthsISO, formatDate, formatDuration, todayISO, workspaceTimezone } from "@/lib/format";
import { clientProfit, finishedLogs, isRunning, logDay, within } from "@/lib/reports";
import { isInvoicedTime, isUnbilledTime, needsTimeCheck } from "@/lib/invoicedTime";
import { taskClientId } from "@/lib/taskClient";
import { isOwnCompany } from "@/lib/ownCompany";
import { finishedAt } from "@/lib/taskFinished";

export const DURATION = "duration";
const minutesOf = (log) => Math.max(0, Math.round(Number(log?.duration_minutes) || 0));
const sum = (items, pick = (item) => item.minutes) => items.reduce((total, item) => total + (pick(item) || 0), 0);
const personName = (user) => user?.full_name || user?.email || "Unknown person";
const byName = (a, b) => String(a.name).localeCompare(String(b.name));

// --- Who sees what ----------------------------------------------------------------

/**
 * Staff see only their own time and their own tasks. Applied here, before any report
 * is made, so nothing else can reach the screen or a download.
 */
export function scopeFor(data, user) {
  if (user?.role === "admin") return data;
  const me = user?.id || "";
  return {
    ...data,
    // All readable tasks stay, to find each entry's client; only their own are counted.
    scopeUserId: me,
    timeLogs: (data.timeLogs || []).filter((log) => log.user_id === me),
    users: (data.users || []).filter((person) => person.id === me),
    invoices: [], incomeEntries: [], expenses: [], payslips: [],
  };
}

// --- One time entry, as every report reads it --------------------------------------------

export const NO_CLIENT = "none";
const ownKey = (id) => `own:${id}`;

/** How the entry was made: "timer", "manual", or "probably_manual" for old typed-in entries. */
export function entryMethod(log) {
  if (log.entry_method === "manual" || log.entry_method === "timer") return log.entry_method;
  if (!log.start_time) return "manual";
  const start = new Date(log.start_time);
  // Timers save seconds; a typed-in start is on the whole minute.
  return start.getUTCSeconds() === 0 && start.getUTCMilliseconds() === 0 ? "probably_manual" : "timer";
}
export const isManual = (entry) => entry.method !== "timer";
export const METHOD_LABELS = { timer: "Timer", manual: "Typed in", probably_manual: "Probably typed in" };

export function lookups(data) {
  const map = (list = []) => Object.fromEntries(list.map((item) => [item.id, item]));
  return {
    taskMap: map(data.tasks), projectMap: map(data.projects), clientMap: map(data.clients), userMap: map(data.users),
  };
}

/** The client group an entry or task belongs to: a client, our own company, or No client. */
function groupOf(clientId, look) {
  if (!clientId) return { key: NO_CLIENT, kind: "none", clientId: "", name: "No client" };
  const client = look.clientMap[clientId];
  if (isOwnCompany(client)) return { key: ownKey(clientId), kind: "own", clientId, name: `Our own company (${client.company_name || client.name || "us"})` };
  return { key: clientId, kind: "client", clientId, name: client?.company_name || client?.name || "Unknown client" };
}

export function entryView(log, look) {
  const task = look.taskMap[log.task_id];
  const clientId = taskClientId(task, look.projectMap);
  const group = task || !log.task_id ? groupOf(clientId, look) : { key: NO_CLIENT, kind: "none", clientId: "", name: "No client" };
  const user = look.userMap[log.user_id];
  const deleted = Boolean(log.task_id) && !task;
  return {
    id: log.id,
    log,
    day: logDay(log),
    minutes: minutesOf(log),
    userId: log.user_id || "",
    person: personName(user),
    personLeft: Boolean(user) && (user.status || "active") !== "active",
    taskId: log.task_id || "",
    projectId: task?.project_id || "",
    taskTitle: task ? task.title || "Untitled task" : log.task_id ? "Deleted task" : "No task",
    taskDeleted: deleted,
    group,
    billable: Boolean(log.is_billable),
    invoiced: isInvoicedTime(log),
    // The Dashboard's Unbilled hours: billable, not on an invoice, never our own company.
    notInvoiced: isUnbilledTime(log) && group.kind !== "own",
    method: entryMethod(log),
    start: log.start_time || "",
    end: log.end_time || "",
    note: String(log.description || ""),
    check: needsTimeCheck(log),
    edited: Array.isArray(log.duration_edits) && log.duration_edits.length > 0,
  };
}

/**
 * The finished entries in the range that match the filters, and the running timers left out.
 * filters: { clientId ("", a client id, or "none"), userId, projectId, billable ("", "yes", "no") }
 */
export function selectEntries(data, range, filters = {}) {
  const look = lookups(data);
  const matches = (entry) => (!filters.clientId || (filters.clientId === NO_CLIENT ? entry.group.kind === "none" : entry.group.clientId === filters.clientId))
    && (!filters.userId || entry.userId === filters.userId)
    && (!filters.projectId || entry.projectId === filters.projectId)
    && (!filters.billable || (filters.billable === "yes" ? entry.billable : !entry.billable));
  const entries = finishedLogs({ timeLogs: data.timeLogs || [] }, range).map((log) => entryView(log, look)).filter(matches);
  const running = (data.timeLogs || []).filter((log) => isRunning(log) && within(logDay(log), range)).map((log) => entryView(log, look)).filter(matches);
  return { entries, running: running.length, look };
}

const checks = (entries) => entries.filter((entry) => entry.check).map((entry) => ({ id: entry.id, person: entry.person, task: entry.taskTitle, day: entry.day, minutes: entry.minutes, to: `/time?edit=${entry.id}` }));
const noClientEntries = (entries) => entries.filter((entry) => entry.group.kind === "none");

/** Column helpers for the sections the PDF and Excel print. */
const col = (key, label, type) => ({ key, label, ...(type ? { type } : {}) });

// --- 2. Time by client ----------------------------------------------------------------

export function timeByClient(data, range, filters = {}) {
  const { entries, running } = selectEntries(data, range, filters);
  const groups = new Map();
  for (const entry of entries) {
    if (!groups.has(entry.group.key)) groups.set(entry.group.key, { ...entry.group, entries: [] });
    groups.get(entry.group.key).entries.push(entry);
  }
  const shaped = [...groups.values()].map((group) => {
    const tasks = new Map();
    const people = new Map();
    for (const entry of group.entries) {
      const taskKey = entry.taskId || `none-${entry.id}`;
      if (!tasks.has(taskKey)) tasks.set(taskKey, { taskId: entry.taskId, title: entry.taskTitle, deleted: entry.taskDeleted, entries: [] });
      tasks.get(taskKey).entries.push(entry);
      if (!people.has(entry.userId)) people.set(entry.userId, { userId: entry.userId, name: entry.person, left: entry.personLeft, minutes: 0 });
      people.get(entry.userId).minutes += entry.minutes;
    }
    return {
      ...group,
      minutes: sum(group.entries),
      billable: sum(group.entries.filter((entry) => entry.billable)),
      invoiced: sum(group.entries.filter((entry) => entry.invoiced)),
      notInvoiced: sum(group.entries.filter((entry) => entry.notInvoiced)),
      taskCount: new Set(group.entries.filter((entry) => entry.taskId).map((entry) => entry.taskId)).size,
      people: [...people.values()].sort((a, b) => b.minutes - a.minutes),
      tasks: [...tasks.values()].map((task) => ({ ...task, minutes: sum(task.entries), entries: task.entries.sort((a, b) => `${a.day}${a.start}`.localeCompare(`${b.day}${b.start}`)) })).sort((a, b) => b.minutes - a.minutes),
    };
  });
  // Clients first (most hours first), then our own company, then No client, so neither is hidden.
  const order = { client: 0, own: 1, none: 2 };
  shaped.sort((a, b) => order[a.kind] - order[b.kind] || b.minutes - a.minutes || a.name.localeCompare(b.name));
  const total = {
    minutes: sum(shaped), billable: sum(shaped, (g) => g.billable), invoiced: sum(shaped, (g) => g.invoiced),
    notInvoiced: sum(shaped, (g) => g.notInvoiced), taskCount: new Set(entries.filter((entry) => entry.taskId).map((entry) => entry.taskId)).size,
  };
  const row = (group) => ({ client: group.name, total: group.minutes, billable: group.billable, invoiced: group.invoiced, notInvoiced: group.notInvoiced, tasks: group.taskCount, people: group.people.map((person) => `${person.name} ${formatDuration(person.minutes)}`).join(", ") });
  return {
    id: "time-client",
    title: "Time by client",
    groups: shaped,
    total,
    running,
    checks: checks(entries),
    noClient: noClientEntries(entries),
    sections: [
      {
        title: "Hours by client",
        columns: [col("client", "Client"), col("total", "Total", DURATION), col("billable", "Billable", DURATION), col("invoiced", "Invoiced", DURATION), col("notInvoiced", "Not invoiced yet", DURATION), col("tasks", "Tasks", "number"), col("people", "Hours by person")],
        rows: shaped.map(row),
        total: { client: "Total", total: total.minutes, billable: total.billable, invoiced: total.invoiced, notInvoiced: total.notInvoiced, tasks: total.taskCount, people: "" },
        note: notes({ running, entries }),
        empty: "No time logged in this period.",
      },
      {
        title: "Every entry",
        columns: [col("client", "Client"), col("task", "Task"), col("date", "Date", "date"), col("start", "Start"), col("end", "End"), col("hours", "Hours", DURATION), col("person", "Person"), col("how", "How"), col("note", "Note")],
        rows: shaped.flatMap((group) => group.tasks.flatMap((task) => task.entries.map((entry) => entryRow(entry, group.name)))),
        empty: "No time logged in this period.",
      },
    ],
  };
}

/** A clock time "14:05" in the workspace timezone, or "" when the entry has none. */
export function clockTime(iso, timezone = workspaceTimezone()) {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  try {
    return new Intl.DateTimeFormat("en-GB", { timeZone: timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(date);
  } catch {
    return new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(date);
  }
}

function entryRow(entry, clientName) {
  return {
    client: clientName, task: entry.taskTitle, date: entry.day, start: clockTime(entry.start), end: clockTime(entry.end),
    hours: entry.minutes, person: entry.person, how: METHOD_LABELS[entry.method], note: entry.note,
  };
}

function notes({ running, entries }) {
  return [
    running ? `${running} running timer${running === 1 ? " is" : "s are"} left out until stopped.` : "",
    checks(entries).length ? `${checks(entries).length} entr${checks(entries).length === 1 ? "y is" : "ies are"} over 12 hours: check ${checks(entries).length === 1 ? "it" : "them"}.` : "",
    noClientEntries(entries).length ? `${formatDuration(sum(noClientEntries(entries)))} has no client: set the task's client to fix it.` : "",
    "Each entry counts on its date, as on Time Tracking.",
  ].filter(Boolean).join(" ");
}

// --- 3. Time by staff -------------------------------------------------------------------

/** The days of a range up to today (never days still to come). */
export function rangeDays(range, today = todayISO()) {
  const days = [];
  const last = range.to < today ? range.to : today;
  for (let day = range.from; day <= last; day = addDaysISO(day, 1)) days.push(day);
  return days;
}
const isWorkingDay = (iso) => new Date(`${iso}T00:00:00Z`).getUTCDay() !== 0; // Monday to Saturday

export function timeByStaff(data, range, filters = {}, { today = todayISO() } = {}) {
  const { entries, running } = selectEntries(data, range, filters);
  const days = rangeDays(range, today);
  const people = new Map();
  // Everyone in the team who could have logged time, so a day with none shows; plus anyone who did.
  for (const person of data.users || []) {
    if (person.role === "customer" || (filters.userId && person.id !== filters.userId)) continue;
    if ((person.status || "active") !== "active") continue;
    people.set(person.id, { userId: person.id, name: personName(person), left: false, entries: [] });
  }
  for (const entry of entries) {
    if (!people.has(entry.userId)) people.set(entry.userId, { userId: entry.userId, name: entry.person, left: entry.personLeft, entries: [] });
    people.get(entry.userId).entries.push(entry);
  }
  // Filtering by client, project or billable: show only the people with such time.
  const narrowed = Boolean(filters.clientId || filters.projectId || filters.billable);
  const list = [...people.values()].filter((person) => !narrowed || person.entries.length).map((person) => {
    const byDay = new Map();
    for (const entry of person.entries) {
      if (!byDay.has(entry.day)) byDay.set(entry.day, []);
      byDay.get(entry.day).push(entry);
    }
    return {
      ...person,
      minutes: sum(person.entries),
      days: [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([day, list]) => ({
        day, minutes: sum(list),
        clients: [...new Set(list.map((entry) => entry.group.name))],
        tasks: [...new Set(list.map((entry) => entry.taskTitle))],
        entries: list,
      })),
      emptyDays: days.filter((day) => isWorkingDay(day) && !byDay.has(day)),
    };
  }).sort((a, b) => b.minutes - a.minutes || byName(a, b));
  return {
    id: "time-staff",
    title: "Time by staff",
    people: list,
    total: { minutes: sum(list) },
    running,
    checks: checks(entries),
    noClient: noClientEntries(entries),
    sections: [
      {
        title: "Hours by person",
        columns: [col("person", "Person"), col("total", "Total", DURATION), col("days", "Days with time", "number"), col("empty", "Working days with no time")],
        rows: list.map((person) => ({ person: `${person.name}${person.left ? " (left)" : ""}`, total: person.minutes, days: person.days.length, empty: person.emptyDays.map(formatDate).join(", ") })),
        total: { person: "Total", total: sum(list), days: "", empty: "" },
        note: `${notes({ running, entries })} Working days are Monday to Saturday.`,
        empty: "No one to show for these filters.",
      },
      {
        title: "Each day",
        columns: [col("person", "Person"), col("date", "Date", "date"), col("hours", "Hours", DURATION), col("clients", "Clients"), col("tasks", "Tasks")],
        rows: list.flatMap((person) => person.days.map((day) => ({ person: person.name, date: day.day, hours: day.minutes, clients: day.clients.join(", "), tasks: day.tasks.join(", ") }))),
        empty: "No time logged in this period.",
      },
    ],
  };
}

// --- 4. Tasks by client ------------------------------------------------------------------

const createdDay = (task) => logDay({ created_date: task.created_date });

export function tasksByClient(data, range, filters = {}, { today = todayISO() } = {}) {
  const look = lookups(data);
  // Hours on each task: all of its time, so the average per finished task is the whole job.
  const minutesByTask = new Map();
  for (const log of data.timeLogs || []) {
    if (isRunning(log) || !log.task_id) continue;
    minutesByTask.set(log.task_id, (minutesByTask.get(log.task_id) || 0) + minutesOf(log));
  }
  const counted = data.scopeUserId ? (data.tasks || []).filter((task) => task.assigned_to === data.scopeUserId) : data.tasks || [];
  const rows = counted.map((task) => {
    const group = groupOf(taskClientId(task, look.projectMap), look);
    const finished = finishedAt(task);
    const finishedDay = finished.at ? logDay({ start_time: finished.at }) : "";
    const due = task.deadline || "";
    const open = task.status !== "done";
    return {
      task, group,
      title: task.title || "Untitled task",
      status: task.status || "todo",
      staff: task.assigned_to ? personName(look.userMap[task.assigned_to]) : "Nobody",
      staffLeft: Boolean(look.userMap[task.assigned_to]) && (look.userMap[task.assigned_to].status || "active") !== "active",
      due,
      created: within(createdDay(task), range),
      finishedIn: Boolean(finishedDay) && within(finishedDay, range),
      finishedDay,
      finishedSource: finished.source,
      // Done, but when it was finished was never saved.
      doneNotRecorded: !open && !finished.at,
      open,
      overdue: open && Boolean(due) && due < today,
      late: Boolean(finishedDay) && Boolean(due) && finishedDay > due,
      minutes: minutesByTask.get(task.id) || 0,
    };
  }).filter((row) => (!filters.clientId || (filters.clientId === NO_CLIENT ? row.group.kind === "none" : row.group.clientId === filters.clientId))
    && (!filters.userId || row.task.assigned_to === filters.userId)
    && (!filters.projectId || row.task.project_id === filters.projectId))
    // In the report: made or finished in the period, or still open.
    .filter((row) => row.created || row.finishedIn || row.open);
  const groups = new Map();
  for (const row of rows) {
    if (!groups.has(row.group.key)) groups.set(row.group.key, { ...row.group, tasks: [] });
    groups.get(row.group.key).tasks.push(row);
  }
  const order = { client: 0, own: 1, none: 2 };
  const shaped = [...groups.values()].map((group) => {
    const finished = group.tasks.filter((row) => row.finishedIn);
    return {
      ...group,
      created: group.tasks.filter((row) => row.created).length,
      finished: finished.length,
      open: group.tasks.filter((row) => row.open).length,
      overdue: group.tasks.filter((row) => row.overdue).length,
      late: finished.filter((row) => row.late).length,
      notRecorded: group.tasks.filter((row) => row.doneNotRecorded && row.created).length,
      averageMinutes: finished.length ? Math.round(sum(finished) / finished.length) : null,
      tasks: group.tasks.sort((a, b) => Number(b.open) - Number(a.open) || String(a.due || "9999").localeCompare(String(b.due || "9999"))),
    };
  }).sort((a, b) => order[a.kind] - order[b.kind] || b.tasks.length - a.tasks.length || a.name.localeCompare(b.name));
  const all = shaped.flatMap((group) => group.tasks);
  const finishedAll = all.filter((row) => row.finishedIn);
  const STATUS = { todo: "To do", in_progress: "In progress", review: "In review", done: "Done", blocked: "Blocked" };
  return {
    id: "tasks-client",
    title: "Tasks by client",
    groups: shaped,
    sections: [
      {
        title: "Tasks by client",
        columns: [col("client", "Client"), col("created", "Created", "number"), col("finished", "Finished", "number"), col("open", "Still open", "number"), col("overdue", "Overdue", "number"), col("late", "Finished late", "number"), col("average", "Average per finished task", DURATION)],
        rows: shaped.map((group) => ({ client: group.name, created: group.created, finished: group.finished, open: group.open, overdue: group.overdue, late: group.late, average: group.averageMinutes ?? "" })),
        total: { client: "Total", created: sum(shaped, (g) => g.created), finished: finishedAll.length, open: sum(shaped, (g) => g.open), overdue: sum(shaped, (g) => g.overdue), late: sum(shaped, (g) => g.late), average: finishedAll.length ? Math.round(sum(finishedAll) / finishedAll.length) : "" },
        note: "Finished counts tasks whose finished date is in the period. A task finished before its date was saved shows \u201cNot recorded\u201d and is not counted as finished or late. Hours are all the time on the task.",
        empty: "No tasks in this period.",
      },
      {
        title: "The tasks",
        columns: [col("client", "Client"), col("task", "Task"), col("status", "Status"), col("staff", "Staff"), col("due", "Due", "date"), col("finished", "Finished"), col("hours", "Hours", DURATION)],
        rows: shaped.flatMap((group) => group.tasks.map((row) => ({
          client: group.name, task: row.title, status: `${STATUS[row.status] || row.status}${row.overdue ? " (overdue)" : row.late ? " (late)" : ""}`,
          staff: `${row.staff}${row.staffLeft ? " (left)" : ""}`, due: row.due, finished: row.open ? "" : row.finishedDay ? formatDate(row.finishedDay) : "Not recorded", hours: row.minutes,
        }))),
        empty: "No tasks in this period.",
      },
    ],
  };
}

// --- 5. Daily and hourly ---------------------------------------------------------------------

/** The local day and hour of an instant in the workspace timezone. */
function localParts(date, timezone) {
  const format = (zone) => Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }).formatToParts(date).map(({ type, value }) => [type, value]));
  let parts;
  try { parts = format(timezone); } catch { parts = format("Asia/Kolkata"); }
  return { day: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour), minute: Number(parts.minute), second: Number(parts.second) };
}

/**
 * An entry cut at every hour and at midnight, in the workspace timezone:
 * [{ day, hour, minutes }]. Its minutes are spread over the clock from its start,
 * so they always add up to the entry's own hours.
 */
export function splitByClock(entry, timezone = workspaceTimezone()) {
  const start = new Date(entry.start);
  if (!entry.start || Number.isNaN(start.getTime()) || !entry.minutes) return [];
  const pieces = [];
  let at = start.getTime();
  let left = entry.minutes * 60000;
  while (left > 0) {
    const parts = localParts(new Date(at), timezone);
    const toNextHour = ((60 - parts.minute) * 60 - parts.second) * 1000 - (at % 1000);
    const take = Math.min(left, toNextHour > 0 ? toNextHour : 3600000);
    const last = pieces.at(-1);
    if (last && last.day === parts.day && last.hour === parts.hour) last.ms += take;
    else pieces.push({ day: parts.day, hour: parts.hour, ms: take });
    at += take;
    left -= take;
  }
  // Whole minutes, with any rounding left on the last piece, so the total stays exact.
  let given = 0;
  return pieces.map((piece, index) => {
    const minutes = index === pieces.length - 1 ? entry.minutes - given : Math.round(piece.ms / 60000);
    given += minutes;
    return { day: piece.day, hour: piece.hour, minutes };
  }).filter((piece) => piece.minutes > 0);
}

export function dailyHourly(data, range, filters = {}, { today = todayISO(), timezone = workspaceTimezone() } = {}) {
  const { entries, running } = selectEntries(data, range, filters);
  const days = rangeDays(range, today).map((day) => ({ day, minutes: 0, manual: 0 }));
  const dayIndex = new Map(days.map((item, index) => [item.day, index]));
  const hours = Array.from({ length: 24 }, (_, hour) => ({ hour, minutes: 0, manual: 0 }));
  let noClock = 0;
  let outside = 0;
  for (const entry of entries) {
    const manual = isManual(entry);
    const pieces = splitByClock(entry, timezone);
    if (!pieces.length) {
      // No start time: counted on its day, but its time of day is not known.
      noClock += entry.minutes;
      const index = dayIndex.get(entry.day);
      if (index != null) { days[index].minutes += entry.minutes; if (manual) days[index].manual += entry.minutes; }
      continue;
    }
    for (const piece of pieces) {
      hours[piece.hour].minutes += piece.minutes;
      if (manual) hours[piece.hour].manual += piece.minutes;
      const index = dayIndex.get(piece.day);
      // Past midnight into a day outside the period: still in the hours chart, noted apart.
      if (index == null) { outside += piece.minutes; continue; }
      days[index].minutes += piece.minutes;
      if (manual) days[index].manual += piece.minutes;
    }
  }
  const total = sum(entries);
  const manualMinutes = sum(entries.filter(isManual));
  const label = (hour) => `${String(hour).padStart(2, "0")}:00–${String((hour + 1) % 24).padStart(2, "0")}:00`;
  return {
    id: "time-daily",
    title: "Daily and hourly",
    days, hours, total, manualMinutes, noClock, outside, running,
    checks: checks(entries),
    noClient: noClientEntries(entries),
    sections: [
      {
        title: "Hours per day",
        columns: [col("date", "Date", "date"), col("hours", "Hours", DURATION), col("manual", "Of which typed in", DURATION)],
        rows: days.map((item) => ({ date: item.day, hours: item.minutes, manual: item.manual })),
        total: { date: "Total", hours: sum(days), manual: sum(days, (item) => item.manual) },
        note: [
          "Entries that pass midnight are split between the two days.",
          outside ? `${formatDuration(outside)} ran past the end of the period and is left out of the days above, but counted in the period total ${formatDuration(total)}.` : "",
          running ? `${running} running timer${running === 1 ? " is" : "s are"} left out.` : "",
        ].filter(Boolean).join(" "),
        empty: "No days in this period.",
      },
      {
        title: "Hours by time of day",
        columns: [col("time", "Time"), col("hours", "Hours", DURATION), col("manual", "Of which typed in", DURATION)],
        rows: hours.filter((item) => item.minutes).map((item) => ({ time: label(item.hour), hours: item.minutes, manual: item.manual })),
        note: [
          "Entries are split at each hour. Typed-in entries may not have an exact start time.",
          noClock ? `${formatDuration(noClock)} has no start time, so it is not in this chart.` : "",
        ].filter(Boolean).join(" "),
        empty: "No time logged in this period.",
      },
    ],
  };
}

// --- 6. Worth it? (admins) ---------------------------------------------------------------------

/**
 * For each client: fee received without tax, hours, real rate per hour, staff cost and
 * profit, read straight from the Client profit report (clientProfit), so both always agree.
 * Only the client and date filters apply: staff cost needs every person's time.
 */
export function worthIt(inputs, range, filters = {}) {
  const profit = clientProfit(inputs, range);
  const pick = (row) => !filters.clientId || (filters.clientId === NO_CLIENT ? !row.clientId : row.clientId === filters.clientId);
  const shape = (row) => {
    const fee = row.income.value;
    const minutes = row.minutes || 0;
    return {
      client: row.client,
      fee: row.income,
      hours: minutes,
      rate: minutes ? Math.round((fee / (minutes / 60)) * 100) / 100 : "",
      staff: row.staff,
      expenses: row.expenses,
      profit: row.profit,
      note: row.note,
    };
  };
  const columns = [col("client", "Client"), col("fee", "Fee received (without tax)", "money"), col("hours", "Hours", DURATION), col("rate", "Real rate per hour", "money"), col("staff", "Staff cost", "money"), col("expenses", "Linked expenses", "money"), col("profit", "Profit", "money"), col("note", "Note")];
  const sections = profit.sections.map((section) => {
    if (section.key === "clients") {
      return {
        title: "What each client brings in for the time",
        columns,
        rows: section.rows.filter(pick).map(shape),
        note: "The same figures as the Client profit report. Real rate per hour is the fee received divided by the hours spent. Profit is the fee less linked expenses and staff cost.",
        empty: "No income or time in this period.",
      };
    }
    if (section.key === "own") {
      const rows = section.rows.filter(pick).map(shape);
      return rows.length ? { title: "Our own company", columns, rows, note: section.note } : null;
    }
    return section;
  }).filter(Boolean);
  return { id: "worth-it", title: "Worth it?", sections };
}

// --- 7. The monthly client report ---------------------------------------------------------------

/**
 * One client, one month: tasks done, posts published, hours by task, total hours.
 * It never holds cost, rate, profit, internal notes, descriptions or another client.
 * Staff names are left out unless showStaff. Each line has an id, so it can be hidden.
 */
export function clientMonthReport(data, clientId, month, { showStaff = false } = {}) {
  const look = lookups(data);
  const range = { from: `${month}-01`, to: addDaysISO(`${addMonthsISO(month, 1)}-01`, -1) };
  const client = look.clientMap[clientId];
  const ofClient = (task) => taskClientId(task, look.projectMap) === clientId;
  const done = (data.tasks || []).filter((task) => ofClient(task) && task.status === "done").map((task) => ({ task, finished: finishedAt(task) }))
    .filter(({ finished }) => finished.at && within(logDay({ start_time: finished.at }), range))
    .sort((a, b) => a.finished.at.localeCompare(b.finished.at));
  const posts = (data.posts || []).filter((post) => post.client_id === clientId && post.published_at && within(logDay({ start_time: post.published_at }), range))
    .sort((a, b) => String(a.published_at).localeCompare(String(b.published_at)));
  const { entries } = selectEntries({ ...data, timeLogs: data.timeLogs || [] }, range, { clientId });
  const byTask = new Map();
  for (const entry of entries) {
    const key = entry.taskId || "other";
    if (!byTask.has(key)) byTask.set(key, { id: `hours-${key}`, title: entry.taskDeleted ? "Other work" : entry.taskTitle, minutes: 0, people: new Map() });
    const line = byTask.get(key);
    line.minutes += entry.minutes;
    line.people.set(entry.person, (line.people.get(entry.person) || 0) + entry.minutes);
  }
  const staffText = (people) => [...people].map(([name, minutes]) => `${name} ${formatDuration(minutes)}`).join(", ");
  return {
    clientName: client?.company_name || client?.name || "Client",
    month,
    range,
    tasksDone: done.map(({ task, finished }) => ({ id: `task-${task.id}`, title: task.title || "Untitled task", date: logDay({ start_time: finished.at }), ...(showStaff && task.assigned_to ? { staff: personName(look.userMap[task.assigned_to]) } : {}) })),
    posts: posts.map((post) => ({ id: `post-${post.id}`, title: post.title || "Post", date: logDay({ start_time: post.published_at }), platform: post.platform || "" })),
    hours: [...byTask.values()].sort((a, b) => b.minutes - a.minutes).map((line) => ({ id: line.id, title: line.title, minutes: line.minutes, ...(showStaff ? { staff: staffText(line.people) } : {}) })),
  };
}

/** The report with the hidden lines taken out, and the total hours of what is left. */
export function visibleClientReport(report, hidden = new Set()) {
  const keep = (lines) => lines.filter((line) => !hidden.has(line.id));
  const hours = keep(report.hours);
  return { ...report, tasksDone: keep(report.tasksDone), posts: keep(report.posts), hours, totalMinutes: sum(hours) };
}

// --- 8. Copy summary for WhatsApp -------------------------------------------------------------------

/** A short summary of a report. Staff summaries never hold money (their reports have none). */
export function whatsappSummary(report, range) {
  const lines = [`*${report.title}*`, range.label, ""];
  if (report.id === "time-client") {
    for (const group of report.groups) lines.push(`${group.name}: ${formatDuration(group.minutes)} (${group.taskCount} task${group.taskCount === 1 ? "" : "s"})`);
    lines.push("", `Total: ${formatDuration(report.total.minutes)}, billable ${formatDuration(report.total.billable)}, not invoiced yet ${formatDuration(report.total.notInvoiced)}`);
  } else if (report.id === "time-staff") {
    for (const person of report.people) lines.push(`${person.name}: ${formatDuration(person.minutes)}${person.emptyDays.length ? `, ${person.emptyDays.length} working day${person.emptyDays.length === 1 ? "" : "s"} with no time` : ""}`);
    lines.push("", `Total: ${formatDuration(report.total.minutes)}`);
  } else if (report.id === "tasks-client") {
    for (const group of report.groups) lines.push(`${group.name}: ${group.finished} finished, ${group.open} open${group.overdue ? `, ${group.overdue} overdue` : ""}`);
  } else if (report.id === "time-daily") {
    for (const day of report.days.filter((item) => item.minutes)) lines.push(`${formatDate(day.day)}: ${formatDuration(day.minutes)}`);
    lines.push("", `Total: ${formatDuration(report.total)}`);
  } else {
    const section = report.sections[0];
    for (const row of section.rows) lines.push(section.columns.map((column) => plainText(row[column.key], column)).filter(Boolean).join(" · "));
  }
  if (report.running) lines.push(`(${report.running} running timer${report.running === 1 ? "" : "s"} not counted)`);
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** A cell as text: minutes as "7h 52m", dates as on the page. */
export function plainText(value, column) {
  const plain = value && typeof value === "object" && "value" in value ? value.value : value;
  if (plain === "" || plain == null) return "";
  if (column.type === DURATION) return formatDuration(plain);
  if (column.type === "date") return formatDate(plain);
  return String(plain);
}
