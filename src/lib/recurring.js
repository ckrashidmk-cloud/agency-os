// Recurring invoices: schedules that make DRAFT invoices, one per period.
//
// A schedule is a RecurringInvoice record (admin-only, migration
// 20270109000000_recurring_and_service_rates.sql):
//   name, client_id, currency, items, discount_percent, tax_enabled, tax_type,
//   tax_rate, place_of_supply, client_tax_id, notes, terms, due_days, purpose
//   start_date "yyyy-MM-dd", repeat "monthly" | "quarterly" | "yearly",
//   day_of_month 1-31, end_date "" (until stopped) or "yyyy-MM-dd"
//   status "active" | "paused"
//   last_period   the latest period already handled (made or skipped), or ""
//   needs_review  true after a resume: due periods are listed, never made on their own
//
// Rules:
//   * Only drafts are made. Nothing is marked as sent or emailed.
//   * One draft per period: its record id is fixed (rec-<schedule>-<period>), and
//     the database refuses a second draft for the same schedule and period.
//   * When exactly one period is due, it is made. When more are due (missed
//     periods, or a resume), none are made: they are listed and you choose.
//   * Dates are workspace dates (Asia/Kolkata by default). A day the month does
//     not have (31 in April) is the month's last day.
import { db } from "@/lib/dataClient";
import { addDaysISO, nowISO, todayISO } from "@/lib/format";
import { exchangeFields } from "@/lib/money";
import { invoiceTotals, round2 } from "@/lib/invoices";

export const REPEATS = [
  { value: "monthly", label: "Monthly", months: 1 },
  { value: "quarterly", label: "Quarterly", months: 3 },
  { value: "yearly", label: "Yearly", months: 12 },
];
export const RECURRING_MIGRATION = "20270109000000_recurring_and_service_rates.sql";
// Never list more than this many periods at once (a very old start date).
const MAX_PERIODS = 120;

// Recurring expenses also repeat every 2 or every 6 months (see recurringExpenses.js).
// Invoice schedules offer only REPEATS, so they never use those two.
export const EXPENSE_REPEATS = [
  { value: "monthly", label: "Monthly", months: 1 },
  { value: "every_2_months", label: "Every 2 months", months: 2 },
  { value: "quarterly", label: "Every 3 months", months: 3 },
  { value: "every_6_months", label: "Every 6 months", months: 6 },
  { value: "yearly", label: "Every year", months: 12 },
];
const monthsFor = (repeat) => EXPENSE_REPEATS.find((item) => item.value === repeat)?.months || 1;
const pad = (value) => String(value).padStart(2, "0");
const lastDay = (year, month) => new Date(Date.UTC(year, month, 0)).getUTCDate();
const isDate = (value) => /^\d{4}-\d{2}-\d{2}$/.test(String(value || ""));

/** The date in a month (month 1-12, any year overflow handled) for a day of month, capped at its last day. */
export function dateInMonth(year, month, dayOfMonth) {
  const index = year * 12 + (month - 1);
  const y = Math.floor(index / 12);
  const m = (index % 12) + 1;
  const day = Math.min(Math.max(1, Math.round(Number(dayOfMonth) || 1)), lastDay(y, m));
  return `${y}-${pad(m)}-${pad(day)}`;
}

/**
 * The schedule's period dates in order, from the first on or after the start
 * date, up to and including `until` (and never past the end date).
 */
export function periodDates(schedule, until) {
  if (!isDate(schedule?.start_date) || !isDate(until)) return [];
  const step = monthsFor(schedule.repeat);
  const [year, month] = schedule.start_date.split("-").map(Number);
  const day = schedule.day_of_month || Number(schedule.start_date.slice(8, 10));
  const last = isDate(schedule.end_date) && schedule.end_date < until ? schedule.end_date : until;
  const dates = [];
  for (let k = 0; dates.length < MAX_PERIODS + 1 && k < 1200; k += 1) {
    const date = dateInMonth(year, month + k * step, day);
    if (date < schedule.start_date) continue;
    if (date > last) break;
    dates.push(date);
  }
  return dates;
}

/**
 * The schedule's period dates from `from` to `to`, both included, however long
 * ago it started (periodDates stops after MAX_PERIODS from the start).
 */
export function periodsBetween(schedule, from, to) {
  if (!isDate(schedule?.start_date) || !isDate(from) || !isDate(to) || to < from) return [];
  const step = monthsFor(schedule.repeat);
  const [year, month] = schedule.start_date.split("-").map(Number);
  const [fromYear, fromMonth] = from.split("-").map(Number);
  const day = schedule.day_of_month || Number(schedule.start_date.slice(8, 10));
  const last = isDate(schedule.end_date) && schedule.end_date < to ? schedule.end_date : to;
  const dates = [];
  // Start one step before the month of `from`, so no date in range is missed.
  let k = Math.max(0, Math.floor(((fromYear * 12 + fromMonth) - (year * 12 + month)) / step) - 1);
  for (let tries = 0; tries < 2000; tries += 1, k += 1) {
    const date = dateInMonth(year, month + k * step, day);
    if (date > last) break;
    if (date >= schedule.start_date && date >= from) dates.push(date);
  }
  return dates;
}

/** The first period after the last handled one, whether past or future, or "" when the schedule has ended. */
export function nextPeriod(schedule) {
  if (!isDate(schedule?.start_date)) return "";
  const step = monthsFor(schedule.repeat);
  const [year, month] = schedule.start_date.split("-").map(Number);
  const day = schedule.day_of_month || Number(schedule.start_date.slice(8, 10));
  for (let k = 0; k < 1200; k += 1) {
    const date = dateInMonth(year, month + k * step, day);
    if (date < schedule.start_date) continue;
    if (isDate(schedule.end_date) && date > schedule.end_date) return "";
    if (!schedule.last_period || date > schedule.last_period) return date;
  }
  return "";
}

/** Periods on or before today that are not handled yet. */
export function duePeriods(schedule, today = todayISO()) {
  return periodDates(schedule, today).filter((date) => !schedule.last_period || date > schedule.last_period);
}

/**
 * What to do with a schedule today:
 *   "make"    exactly one period is due: make its draft
 *   "review"  several are due (or it was just resumed): list them and ask
 *   "none"    nothing is due, or it is paused
 */
export function scheduleAction(schedule, today = todayISO()) {
  if (!schedule || schedule.status === "paused") return { action: "none", periods: [] };
  const periods = duePeriods(schedule, today);
  if (!periods.length) return { action: "none", periods };
  if (periods.length === 1 && !schedule.needs_review) return { action: "make", periods };
  return { action: "review", periods };
}

export const draftIdFor = (schedule, period) => `rec-${schedule.id}-${period}`;

/** The draft invoice for one period: the schedule's items and prices as they are now. */
export function draftFromSchedule(schedule, period) {
  const items = (schedule.items || []).map((item) => ({
    description: item.description || "",
    unit: item.unit || "",
    hsn_sac: item.hsn_sac || "",
    quantity: Number(item.quantity ?? 1),
    rate: Number(item.rate ?? 0),
  }));
  const taxOn = Boolean(schedule.tax_enabled);
  const t = invoiceTotals({ items, discount_percent: schedule.discount_percent, tax_enabled: taxOn, tax_type: schedule.tax_type, tax_rate: schedule.tax_rate });
  const dueDays = Number(schedule.due_days);
  return {
    id: draftIdFor(schedule, period),
    invoice_type: "invoice",
    status: "draft",
    purpose: schedule.purpose || schedule.name || "",
    client_id: schedule.client_id || "",
    project_id: schedule.project_id || "",
    issue_date: period,
    due_days: Number.isFinite(dueDays) && dueDays >= 0 ? dueDays : 7,
    due_date: addDaysISO(period, Number.isFinite(dueDays) && dueDays >= 0 ? dueDays : 7),
    items: t.lines.map((line) => ({ ...line, amount: round2(line.amount) })),
    discount_percent: schedule.discount_percent ?? null,
    tax_enabled: taxOn,
    tax_type: taxOn ? schedule.tax_type || "" : "",
    tax_rate: taxOn ? schedule.tax_rate ?? null : null,
    place_of_supply: taxOn ? schedule.place_of_supply || "" : "",
    client_tax_id: schedule.client_tax_id || "",
    subtotal: t.subtotal,
    discount_amount: t.discount,
    taxable_amount: t.taxable,
    taxes: t.taxes,
    tax_amount: t.tax,
    total_amount: t.total,
    advance_paid: 0,
    balance_due: t.total,
    notes: schedule.notes || "",
    terms: schedule.terms || "",
    currency: schedule.currency || "",
    ...(schedule.currency ? exchangeFields({ currency: schedule.currency, amount: t.total }) : {}),
    payment_schedule: [],
    recurring_id: schedule.id,
    recurring_period: period,
  };
}

const isDuplicate = (error) => error?.code === "23505" || /duplicate key|already exists/i.test(error?.message || "");

/** Make one period's draft, or find the one already made. Never makes a second. */
export async function makeDraft(schedule, period) {
  const id = draftIdFor(schedule, period);
  const existing = await db.entities.Invoice.get(id);
  if (existing) return { invoice: existing, created: false };
  try {
    return { invoice: await db.entities.Invoice.create(draftFromSchedule(schedule, period)), created: true };
  } catch (error) {
    if (!isDuplicate(error)) throw error;
    // Another tab made it at the same moment.
    return { invoice: await db.entities.Invoice.get(id), created: false };
  }
}

const later = (a, b) => (!a ? b : !b ? a : a > b ? a : b);

const latestOf = (periods, from = "") => periods.reduce((max, period) => later(max, period), from);

/**
 * Make drafts for the chosen periods and skip the other `listed` ones. The
 * schedule moves past every listed period, but never past one that failed,
 * so a failed period can be tried again.
 * @returns {Promise<{ made: object[], failed: { period: string, error: Error }[] }>}
 */
export async function resolvePeriods(schedule, { make = [], listed = make } = {}) {
  const made = [];
  const failed = [];
  for (const period of [...make].sort()) {
    try {
      made.push((await makeDraft(schedule, period)).invoice);
    } catch (error) {
      failed.push({ period, error });
    }
  }
  const firstFailed = failed.map((item) => item.period).sort()[0];
  const safe = listed.filter((period) => !firstFailed || period < firstFailed);
  if (safe.length) {
    await db.entities.RecurringInvoice.update(schedule.id, {
      last_period: latestOf(safe, schedule.last_period || ""),
      needs_review: failed.length ? Boolean(schedule.needs_review) : false,
    });
  }
  return { made, failed };
}

/** Skip the next period: it is never made. */
export function skipNextPatch(schedule) {
  const next = nextPeriod(schedule);
  return next ? { last_period: next } : {};
}

export const pausePatch = () => ({ status: "paused", paused_at: nowISO() });
/** Resume: periods from the pause are listed for you to choose, never made on their own. */
export const resumePatch = () => ({ status: "active", needs_review: true, resumed_at: nowISO() });

/**
 * The background run: for each active schedule, make the one due draft, or list
 * several. Runs once per browser session for admins (see useRecurringRun).
 * @returns {Promise<{ made: object[], review: { schedule, periods }[], failed: { schedule, error }[] }>}
 */
export async function runRecurring(today = todayISO()) {
  const schedules = await db.entities.RecurringInvoice.list("-created_date", 500);
  const made = [];
  const review = [];
  const failed = [];
  for (const schedule of schedules || []) {
    const { action, periods } = scheduleAction(schedule, today);
    if (action === "review") review.push({ schedule, periods });
    if (action !== "make") continue;
    try {
      const result = await resolvePeriods(schedule, { make: periods });
      made.push(...result.made);
      result.failed.forEach(({ error }) => failed.push({ schedule, error }));
    } catch (error) {
      failed.push({ schedule, error });
    }
  }
  return { made, review, failed };
}

/** The periods to list for review, across schedules. */
export function missedPeriods(schedules = [], today = todayISO()) {
  return schedules
    .map((schedule) => ({ schedule, ...scheduleAction(schedule, today) }))
    .filter((entry) => entry.action === "review");
}

/** The fields a schedule copies from an invoice or template: never its number, dates or status. */
export function scheduleFieldsFrom(source = {}) {
  return {
    purpose: source.purpose || "",
    items: (source.items || []).map((item) => ({
      description: item.description || "", unit: item.unit || "", hsn_sac: item.hsn_sac || "",
      quantity: item.quantity ?? 1, rate: item.rate ?? 0,
    })),
    discount_percent: source.discount_percent ?? "",
    tax_enabled: Boolean(source.tax_enabled),
    tax_type: source.tax_type || "",
    tax_rate: source.tax_rate ?? "",
    place_of_supply: source.place_of_supply || "",
    notes: source.notes || "",
    terms: source.terms || "",
    due_days: source.due_days ?? "",
    ...(source.is_template ? {} : { client_id: source.client_id || "", currency: source.currency || "", client_tax_id: source.client_tax_id || "" }),
  };
}

/** Drafts made by schedules that are still drafts (waiting for you to check them). */
export const isRecurringDraft = (invoice) => Boolean(invoice?.recurring_id) && invoice?.status === "draft" && !invoice?.is_template;
