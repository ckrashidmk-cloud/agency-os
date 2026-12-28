// The four time and task reports on screen: cards that open to the detail, so they
// work on a phone. The same report objects feed the PDF and Excel downloads.
import React from "react";
import { Link } from "react-router-dom";
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Legend } from "recharts";
import { AlertTriangle, ChevronDown } from "lucide-react";
import { formatDate, formatDuration } from "@/lib/format";
import { METHOD_LABELS, clockTime } from "@/lib/timeReports";
import { cn } from "@/lib/utils";

const STATUS = { todo: "To do", in_progress: "In progress", review: "In review", done: "Done", blocked: "Blocked" };

function Stat({ label, value }) {
  return (
    <div className="min-w-0 rounded-lg border bg-card px-3 py-2">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="truncate text-lg font-semibold tabular-nums">{value}</p>
    </div>
  );
}

/** Running timers left out, entries over 12 hours, and time with no client: never hidden. */
export function TimeWarnings({ report }) {
  const { running = 0, checks = [], noClient = [] } = report;
  if (!running && !checks.length && !noClient.length) return null;
  return (
    <section aria-label="Check these" className="space-y-2 rounded-xl border border-amber-300 bg-amber-50/60 p-3 text-sm dark:border-amber-800 dark:bg-amber-950/30">
      {running > 0 && <p>{running} running timer{running === 1 ? " is" : "s are"} left out until {running === 1 ? "it stops" : "they stop"}.</p>}
      {checks.length > 0 && (
        <div>
          <p className="flex items-center gap-1.5 font-medium"><AlertTriangle className="h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />Over 12 hours: check {checks.length === 1 ? "this entry" : "these entries"}</p>
          <ul className="mt-1 space-y-1">
            {checks.map((check) => (
              <li key={check.id} className="break-words">
                {formatDate(check.day)} · {check.person} · {check.task} · {formatDuration(check.minutes)}{" "}
                <Link to={check.to} className="font-medium underline underline-offset-4">Edit</Link>
              </li>
            ))}
          </ul>
        </div>
      )}
      {noClient.length > 0 && (
        <div>
          <p className="font-medium">No client: {formatDuration(noClient.reduce((total, entry) => total + entry.minutes, 0))}</p>
          <ul className="mt-1 space-y-1">
            {[...new Map(noClient.map((entry) => [entry.taskId || entry.id, entry])).values()].map((entry) => (
              <li key={entry.id} className="break-words">
                {entry.taskTitle}{" "}
                {entry.taskId && !entry.taskDeleted
                  ? <Link to={`/tasks?task=${entry.taskId}`} className="font-medium underline underline-offset-4">Set the client</Link>
                  : <span className="text-muted-foreground">(the task was deleted)</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

function Fold({ title, aside, children, defaultOpen = false }) {
  return (
    <details className="group min-w-0 rounded-xl border bg-card" open={defaultOpen}>
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-3 py-2 [&::-webkit-details-marker]:hidden">
        <ChevronDown className="h-4 w-4 shrink-0 transition-transform group-open:rotate-180" aria-hidden="true" />
        <span className="min-w-0 flex-1 break-words font-medium">{title}</span>
        {aside && <span className="shrink-0 text-sm tabular-nums">{aside}</span>}
      </summary>
      <div className="border-t px-3 py-2">{children}</div>
    </details>
  );
}

function EntryLine({ entry }) {
  const times = entry.start ? `${clockTime(entry.start)}–${clockTime(entry.end)}` : "No start time";
  return (
    <li className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 border-t py-1.5 text-sm first:border-t-0">
      <span className="tabular-nums">{formatDate(entry.day)}</span>
      <span className="tabular-nums text-muted-foreground">{times}</span>
      <span className="font-medium tabular-nums">{formatDuration(entry.minutes)}</span>
      <span>{entry.person}{entry.personLeft ? " (left)" : ""}</span>
      {entry.method !== "timer" && <span className="rounded bg-muted px-1.5 text-xs">{METHOD_LABELS[entry.method]}</span>}
      {entry.edited && <span className="rounded bg-muted px-1.5 text-xs">Edited</span>}
      {entry.check && <Link to={`/time?edit=${entry.id}`} className="text-xs font-medium text-amber-800 underline underline-offset-4">Over 12 hours: edit</Link>}
      {entry.note && <span className="basis-full break-words text-xs text-muted-foreground">{entry.note}</span>}
    </li>
  );
}

export function TimeByClientView({ report }) {
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Stat label="Total" value={formatDuration(report.total.minutes)} />
        <Stat label="Billable" value={formatDuration(report.total.billable)} />
        <Stat label="Invoiced" value={formatDuration(report.total.invoiced)} />
        <Stat label="Not invoiced yet" value={formatDuration(report.total.notInvoiced)} />
      </div>
      <TimeWarnings report={report} />
      {!report.groups.length && <p className="rounded-xl border p-6 text-center text-sm text-muted-foreground">No time logged in this period.</p>}
      {report.groups.map((group) => (
        <Fold key={group.key} title={group.name} aside={formatDuration(group.minutes)}>
          <p className="text-sm text-muted-foreground">
            {group.taskCount} task{group.taskCount === 1 ? "" : "s"} · billable {formatDuration(group.billable)} · invoiced {formatDuration(group.invoiced)}
            {group.kind === "own" ? " · our own company is never invoiced" : ` · not invoiced yet ${formatDuration(group.notInvoiced)}`}
          </p>
          <p className="mt-1 text-sm">{group.people.map((person) => `${person.name}${person.left ? " (left)" : ""} ${formatDuration(person.minutes)}`).join(" · ")}</p>
          <div className="mt-2 space-y-2">
            {group.tasks.map((task) => (
              <Fold key={task.taskId || task.entries[0].id} title={task.title} aside={formatDuration(task.minutes)}>
                <ul>{task.entries.map((entry) => <EntryLine key={entry.id} entry={entry} />)}</ul>
              </Fold>
            ))}
          </div>
        </Fold>
      ))}
    </div>
  );
}

export function TimeByStaffView({ report }) {
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Stat label="Total" value={formatDuration(report.total.minutes)} />
        <Stat label="People" value={report.people.length} />
      </div>
      <TimeWarnings report={report} />
      {!report.people.length && <p className="rounded-xl border p-6 text-center text-sm text-muted-foreground">No one to show for these filters.</p>}
      {report.people.map((person) => (
        <Fold key={person.userId || person.name} title={`${person.name}${person.left ? " (left)" : ""}`} aside={formatDuration(person.minutes)}>
          {person.emptyDays.length > 0 && (
            <p className="mb-2 text-sm text-amber-900 dark:text-amber-200">No time entered on {person.emptyDays.length} working day{person.emptyDays.length === 1 ? "" : "s"}: {person.emptyDays.map(formatDate).join(", ")}</p>
          )}
          {!person.days.length && <p className="text-sm text-muted-foreground">No time in this period.</p>}
          <ul>
            {person.days.map((day) => (
              <li key={day.day} className="border-t py-1.5 text-sm first:border-t-0">
                <span className="flex flex-wrap justify-between gap-2"><span className="tabular-nums">{formatDate(day.day)}</span><span className="font-medium tabular-nums">{formatDuration(day.minutes)}</span></span>
                <span className="block break-words text-xs text-muted-foreground">{day.clients.join(", ")} · {day.tasks.join(", ")}</span>
              </li>
            ))}
          </ul>
        </Fold>
      ))}
    </div>
  );
}

export function TasksByClientView({ report }) {
  const total = report.sections[0].total;
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
        <Stat label="Created" value={total.created} />
        <Stat label="Finished" value={total.finished} />
        <Stat label="Still open" value={total.open} />
        <Stat label="Overdue" value={total.overdue} />
        <Stat label="Finished late" value={total.late} />
      </div>
      {!report.groups.length && <p className="rounded-xl border p-6 text-center text-sm text-muted-foreground">No tasks in this period.</p>}
      {report.groups.map((group) => (
        <Fold key={group.key} title={group.name} aside={`${group.finished} finished · ${group.open} open`}>
          <p className="text-sm text-muted-foreground">
            Created {group.created} · overdue {group.overdue} · finished late {group.late}
            {group.averageMinutes != null ? ` · average ${formatDuration(group.averageMinutes)} per finished task` : ""}
          </p>
          <ul className="mt-2">
            {group.tasks.map((row) => (
              <li key={row.task.id} className="border-t py-1.5 text-sm first:border-t-0">
                <span className="flex flex-wrap items-baseline justify-between gap-2">
                  <Link to={`/tasks?task=${row.task.id}`} className="min-w-0 break-words font-medium underline-offset-4 hover:underline">{row.title}</Link>
                  <span className="tabular-nums">{formatDuration(row.minutes)}</span>
                </span>
                <span className="block text-xs text-muted-foreground">
                  {STATUS[row.status] || row.status} · {row.staff}{row.staffLeft ? " (left)" : ""}
                  {row.due ? ` · due ${formatDate(row.due)}` : ""}
                  {!row.open && ` · finished ${row.finishedDay ? formatDate(row.finishedDay) : "Not recorded"}`}
                  {row.overdue && <span className="font-medium text-destructive"> · overdue</span>}
                  {row.late && <span className="font-medium text-amber-800"> · late</span>}
                </span>
              </li>
            ))}
          </ul>
        </Fold>
      ))}
      <p className="text-xs text-muted-foreground">{report.sections[0].note}</p>
    </div>
  );
}

const hoursOf = (minutes) => Math.round((minutes / 60) * 100) / 100;

export function DailyHourlyView({ report }) {
  const days = report.days.map((day) => ({ name: formatDate(day.day).replace(/[\s/-]\d{4}$/, ""), timer: hoursOf(day.minutes - day.manual), typed: hoursOf(day.manual) }));
  const hours = report.hours.map((item) => ({ name: String(item.hour).padStart(2, "0"), timer: hoursOf(item.minutes - item.manual), typed: hoursOf(item.manual) }));
  const chart = (data, label) => (
    <figure className="min-w-0 rounded-xl border bg-card p-3">
      <figcaption className="mb-2 text-sm font-medium">{label}</figcaption>
      <div className="h-56 w-full">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} margin={{ left: -20, right: 4 }}>
            <CartesianGrid strokeDasharray="3 3" vertical={false} />
            <XAxis dataKey="name" tick={{ fontSize: 11 }} interval="preserveStartEnd" />
            <YAxis tick={{ fontSize: 11 }} allowDecimals={false} />
            <Tooltip formatter={(value) => formatDuration(Math.round(Number(value) * 60))} />
            <Legend wrapperStyle={{ fontSize: 12 }} />
            <Bar dataKey="timer" stackId="h" name="Timer" fill="hsl(var(--chart-1))" />
            <Bar dataKey="typed" stackId="h" name="Typed in" fill="hsl(var(--chart-4))" />
          </BarChart>
        </ResponsiveContainer>
      </div>
    </figure>
  );
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Stat label="Total" value={formatDuration(report.total)} />
        <Stat label="Typed in" value={formatDuration(report.manualMinutes)} />
      </div>
      <TimeWarnings report={report} />
      {chart(days, "Hours per day")}
      {chart(hours, "Hours by time of day")}
      <p className="text-xs text-muted-foreground">{report.sections[0].note} {report.sections[1].note}</p>
    </div>
  );
}

export function TimeReportView({ report }) {
  if (report.id === "time-client") return <TimeByClientView report={report} />;
  if (report.id === "time-staff") return <TimeByStaffView report={report} />;
  if (report.id === "tasks-client") return <TasksByClientView report={report} />;
  if (report.id === "time-daily") return <DailyHourlyView report={report} />;
  return null;
}

export const filterSelectClass = cn("h-11 w-full rounded-md border bg-background px-3 text-sm md:h-10");
