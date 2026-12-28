import { isOwnCompanyTime } from "@/lib/ownCompany";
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

/**
 * Total unbilled minutes (the Dashboard's "Unbilled hours"). Time on the client
 * marked "Our own company" is left out, even old entries saved as billable.
 */
export const unbilledMinutes = (logs = [], lookups = {}) => logs
  .filter((log) => isUnbilledTime(log) && !isOwnCompanyTime(log, lookups))
  .reduce((sum, log) => sum + (Number(log.duration_minutes) || 0), 0);

/**
 * The client's hourly rate for an invoice in `currency`: the client's hourly
 * budget (budget_amount, as the client form saves it), in the client's own
 * currency. 0 (with a reason) when the client is not billed by the hour, or bills
 * in another currency than the invoice.
 */
export function hourlyRateFor(client, currency, workspaceCurrency = "INR") {
  const clientCurrency = client?.currency || workspaceCurrency;
  if (client?.budget_type !== "hourly" || !(Number(client?.budget_amount) > 0)) {
    return { rate: 0, reason: "This client has no hourly rate. Enter the rate for each time line." };
  }
  if (clientCurrency !== currency) {
    return { rate: 0, reason: `The client's hourly rate is in ${clientCurrency}, but this invoice is in ${currency}. Enter the rate for each time line.` };
  }
  return { rate: Number(client.budget_amount), reason: "" };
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
 * What to change so the time entries match the invoice's lines: link the free
 * ones, release the ones whose line was removed. Time this invoice cannot take
 * is never linked: it is a problem the person must fix (see timeProblems).
 * Time on the invoice this one revises stays there: it moves when the original
 * is cancelled.
 */
export function timeLinkChanges({ invoiceId, items = [], logs = [] }) {
  const wanted = new Set(timeIdsOnLines(items));
  const link = [];
  const release = [];
  logs.forEach((log) => {
    if (wanted.has(log.id)) {
      if (!log.invoice_id && !log.already_invoiced && !isRunningTimer(log)) link.push(log.id);
    } else if (invoiceId && log.invoice_id === invoiceId) {
      release.push(log.id);
    }
  });
  return { link, release };
}

const invoiceName = (invoice) => (invoice?.invoice_number ? `invoice ${invoice.invoice_number}` : invoice ? "another draft invoice" : "another invoice");

/**
 * Lines whose time this invoice cannot bill, read from the latest time entries:
 * on another invoice, marked as already invoiced, deleted, or a running timer.
 * Each problem names the line and, where there is one, the invoice that has the time.
 */
export async function timeProblems({ invoiceId = "", revisesInvoiceId = "", items = [], db }) {
  if (!timeIdsOnLines(items).length) return [];
  const logs = await db.entities.TimeLog.list();
  const byId = new Map(logs.map((log) => [log.id, log]));
  const otherIds = [...new Set(logs.map((log) => log.invoice_id).filter((id) => id && id !== invoiceId && id !== revisesInvoiceId))];
  const invoices = new Map(await Promise.all(otherIds.map(async (id) => [id, await db.entities.Invoice.get(id).catch(() => null)])));
  const problems = [];
  items.forEach((item, index) => {
    (item.time_log_ids || []).forEach((id) => {
      const log = byId.get(id);
      let reason = "";
      if (!log) reason = "a time entry on it was deleted";
      else if (isRunningTimer(log)) reason = "a time entry on it is still running";
      else if (log.invoice_id && log.invoice_id !== invoiceId && log.invoice_id !== revisesInvoiceId) reason = `its time is already on ${invoiceName(invoices.get(log.invoice_id))}`;
      else if (!log.invoice_id && log.already_invoiced) reason = "its time is marked as already invoiced";
      if (reason && !problems.some((problem) => problem.line === index + 1 && problem.reason === reason)) {
        problems.push({ line: index + 1, description: String(item.description || "").trim(), reason, invoiceId: log?.invoice_id || "" });
      }
    });
  });
  return problems;
}

/** One message for the person, naming each line to remove or correct. */
export function timeProblemMessage(problems) {
  const lines = problems.map((problem) => `Item ${problem.line}${problem.description ? ` (“${problem.description}”)` : ""}: ${problem.reason}.`);
  return `This invoice cannot be sent until you remove or correct ${problems.length === 1 ? "this line" : "these lines"}, so the same time is not billed twice. ${lines.join(" ")}`;
}

export class TimeProblemError extends Error {
  constructor(problems) {
    super(timeProblemMessage(problems));
    this.name = "TimeProblemError";
    this.problems = problems;
  }
}

/**
 * After an invoice is saved: link the time its lines bill, and release the time
 * whose line was removed. Each link only goes through if the entry is still free
 * (another invoice linking it first makes it a problem, never a silent overwrite).
 * Throws TimeProblemError when a line has time this invoice cannot bill, and the
 * database error when a link fails. Admins only (the database refuses anyone else).
 */
export async function syncInvoicedTime(invoice, items, { db, revisesInvoiceId = "" }) {
  if (!invoice?.id || invoice.is_template || invoice.invoice_type === "proforma" || invoice.status === "cancelled") return { link: [], release: [] };
  const logs = await db.entities.TimeLog.list();
  const changes = timeLinkChanges({ invoiceId: invoice.id, items, logs });
  const byId = new Map(logs.map((log) => [log.id, log]));
  // Someone linked it first: not an error here, timeProblems below names it.
  const linkIfFree = (id) => db.entities.TimeLog.update(id, { invoice_id: invoice.id }, { base: byId.get(id) })
    .catch((error) => { if (error?.code !== "changed_elsewhere") throw error; });
  await Promise.all([
    ...changes.link.map(linkIfFree),
    ...changes.release.map((id) => db.entities.TimeLog.update(id, { invoice_id: undefined }, { base: byId.get(id) })),
  ]);
  const problems = await timeProblems({ invoiceId: invoice.id, revisesInvoiceId, items, db });
  if (problems.length) throw new TimeProblemError(problems);
  return changes;
}
