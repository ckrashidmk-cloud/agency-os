// Time entries billed on an invoice. A time entry is invoiced when it is linked
// to an invoice (invoice_id) or an admin marked it as already invoiced (for
// entries billed before links existed). Only admins change either; the database
// refuses staff (enforce_time_log_invoice_rules).

/** An entry longer than this gets a "Check time" warning. */
export const CHECK_TIME_MINUTES = 12 * 60;

export const isInvoicedTime = (log) => Boolean(log?.invoice_id) || Boolean(log?.already_invoiced);
export const isRunningTimer = (log) => Boolean(log?.start_time) && !log?.end_time;
export const needsTimeCheck = (log) => (Number(log?.duration_minutes) || 0) > CHECK_TIME_MINUTES;

/** Billable, finished, and not on any invoice yet. */
export function isUnbilledTime(log) {
  return Boolean(log?.is_billable) && !isRunningTimer(log) && !isInvoicedTime(log) && (Number(log?.duration_minutes) || 0) > 0;
}

/** The client a time entry belongs to: its task's client, or the task's project's client. */
export function clientOfTime(log, { taskMap = {}, projectMap = {} } = {}) {
  const task = taskMap[log?.task_id];
  if (!task) return "";
  return task.client_id || projectMap[task.project_id]?.client_id || "";
}

/** Unbilled time for one client, oldest first. Running timers are never included. */
export function unbilledTimeFor(clientId, logs = [], lookups = {}) {
  if (!clientId) return [];
  return logs
    .filter((log) => isUnbilledTime(log) && clientOfTime(log, lookups) === clientId)
    .sort((a, b) => String(a.start_time || a.created_date || "").localeCompare(String(b.start_time || b.created_date || "")));
}

/** Total unbilled minutes (the Dashboard's "Unbilled hours"). */
export const unbilledMinutes = (logs = []) => logs.filter(isUnbilledTime).reduce((sum, log) => sum + (Number(log.duration_minutes) || 0), 0);

/**
 * The client's hourly rate for an invoice in `currency`: the client's hourly
 * budget, in the client's own currency. 0 (with a reason) when the client is not
 * billed by the hour, or bills in another currency than the invoice.
 */
export function hourlyRateFor(client, currency, workspaceCurrency = "INR") {
  const clientCurrency = client?.currency || workspaceCurrency;
  if (client?.budget_type !== "hourly" || !(Number(client?.budget) > 0)) {
    return { rate: 0, reason: "This client has no hourly rate. Enter the rate for each time line." };
  }
  if (clientCurrency !== currency) {
    return { rate: 0, reason: `The client's hourly rate is in ${clientCurrency}, but this invoice is in ${currency}. Enter the rate for each time line.` };
  }
  return { rate: Number(client.budget), reason: "" };
}

const hoursOf = (minutes) => Math.round((minutes / 60) * 100) / 100;

/** One invoice line per task, with the hours as the quantity and the entries it bills. */
export function timeLines(logs = [], { taskMap = {}, rate = 0 } = {}) {
  const byTask = new Map();
  logs.forEach((log) => {
    const key = log.task_id || "";
    const group = byTask.get(key) || { minutes: 0, ids: [] };
    group.minutes += Number(log.duration_minutes) || 0;
    group.ids.push(log.id);
    byTask.set(key, group);
  });
  return [...byTask].map(([taskId, group]) => ({
    description: `${taskMap[taskId]?.title || "Time"}: time worked`,
    unit: "hours",
    hsn_sac: "",
    quantity: String(hoursOf(group.minutes)),
    rate: String(rate || 0),
    time_log_ids: group.ids,
  }));
}

/** The time entry ids an invoice's lines bill. */
export const timeIdsOnLines = (items = []) => [...new Set(items.flatMap((item) => (Array.isArray(item.time_log_ids) ? item.time_log_ids : [])))];

/** Lines that bill time but have no rate: warned about before the invoice is sent. */
export const timeLinesWithoutRate = (items = []) => items.filter((item) => (item.time_log_ids || []).length && !(Number(item.rate) > 0));

/**
 * What to change so the time entries match the invoice's lines:
 * link the new ones, release the ones whose line was removed.
 * Time already on another invoice (or marked as already invoiced) is never taken,
 * except from the invoice this one revises: that moves when the original is cancelled.
 */
export function timeLinkChanges({ invoiceId, items = [], logs = [] }) {
  const wanted = new Set(timeIdsOnLines(items));
  const link = [];
  const release = [];
  logs.forEach((log) => {
    if (wanted.has(log.id)) {
      if (!log.invoice_id && !log.already_invoiced && !isRunningTimer(log)) link.push(log.id);
    } else if (log.invoice_id === invoiceId) {
      release.push(log.id);
    }
  });
  return { link, release };
}

/**
 * After an invoice is saved: link the time its lines bill, and release the time
 * whose line was removed. Returns what changed. Admins only (the database refuses
 * anyone else).
 */
export async function syncInvoicedTime(invoice, items, { db }) {
  if (!invoice?.id || invoice.is_template || invoice.invoice_type === "proforma" || invoice.status === "cancelled") return { link: [], release: [] };
  const logs = await db.entities.TimeLog.list();
  const changes = timeLinkChanges({ invoiceId: invoice.id, items, logs });
  await Promise.all([
    ...changes.link.map((id) => db.entities.TimeLog.update(id, { invoice_id: invoice.id })),
    ...changes.release.map((id) => db.entities.TimeLog.update(id, { invoice_id: undefined })),
  ]);
  return changes;
}
