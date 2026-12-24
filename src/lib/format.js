/** @typedef {{ default_currency?: string, currency_display?: string, default_language?: string, date_format?: string, timezone?: string }} AgencySettings */
/** @typedef {Window & { __AGENCY_OS_SETTINGS__?: AgencySettings }} SettingsWindow */
/** @type {SettingsWindow | undefined} */
const settingsWindow = typeof window === "undefined" ? undefined : window;

const currentSettings = () => settingsWindow?.__AGENCY_OS_SETTINGS__ || {};

/** The workspace's currency code (e.g. "INR"). */
export function currencyCode() {
  return currentSettings().default_currency || "INR";
}

/** How amounts show their currency: "symbol" (₹, the default) or "code" (INR). */
export function currencyDisplay() {
  return currentSettings().currency_display === "code" ? "code" : "symbol";
}

/**
 * The short symbol for a currency ("₹", "$", "€"), or the code when there is no
 * distinct symbol: AED shows "AED".
 */
export function currencySymbol(code) {
  if (!code) return "";
  try {
    const part = new Intl.NumberFormat("en", { style: "currency", currency: code, currencyDisplay: "narrowSymbol" })
      .formatToParts(0)
      .find((item) => item.type === "currency");
    return part?.value || code;
  } catch {
    return code;
  }
}

/** "Indian Rupee", or the code when the browser does not know the name. */
export function currencyName(code) {
  try {
    return new Intl.DisplayNames(["en"], { type: "currency" }).of(code) || code;
  } catch {
    return code;
  }
}

/** "₹ INR - Indian Rupee"; a currency without its own symbol shows "AED - United Arab Emirates Dirham". */
export function currencyOptionLabel(code) {
  const symbol = currencySymbol(code);
  return `${symbol && symbol !== code ? `${symbol} ` : ""}${code} - ${currencyName(code)}`;
}

/** For form labels such as "Amount (₹)": the symbol or the code, as the workspace chooses. */
export function currencyLabel(code = currencyCode(), display = currencyDisplay()) {
  return display === "code" ? code : currencySymbol(code);
}

/**
 * Formats an amount in the workspace currency, or in `code` when given (a client's or
 * staff member's own currency). Amounts are never converted; only the symbol changes.
 */
export function formatCurrency(amount, code, { display = currencyDisplay(), maximumFractionDigits = 2, locale: localeOption } = {}) {
  const value = amount == null || isNaN(amount) ? 0 : Number(amount);
  const settings = currentSettings();
  const currency = code || settings.default_currency || "INR";
  const locale = localeOption || settings.default_language || (currency === "INR" ? "en-IN" : "en-US");
  const currencyDisplayOption = display === "code" ? "code" : "narrowSymbol";
  try {
    return new Intl.NumberFormat(locale, { style: "currency", currency, currencyDisplay: currencyDisplayOption, maximumFractionDigits }).format(value);
  } catch {
    return new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits }).format(value);
  }
}

/** Short chart-axis amounts such as "₹100k" or "INR 100k". */
export function formatCurrencyThousands(amount, code = currencyCode(), display = currencyDisplay()) {
  const label = currencyLabel(code, display);
  const thousands = `${(Number(amount || 0) / 1000).toFixed(0)}k`;
  return display === "code" || label.length > 1 ? `${label} ${thousands}` : `${label}${thousands}`;
}

export function formatDuration(minutes) {
  if (!minutes || minutes < 1) return "0m";
  const h = Math.floor(minutes / 60);
  const m = Math.round(minutes % 60);
  if (h === 0) return `${m}m`;
  if (m === 0) return `${h}h`;
  return `${h}h ${m}m`;
}

export function formatDate(dateStr) {
  if (!dateStr) return "—";
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(dateStr);
  const d = new Date(dateOnly ? `${dateStr}T12:00:00Z` : dateStr);
  if (Number.isNaN(d.getTime())) return "—";
  const settings = settingsWindow?.__AGENCY_OS_SETTINGS__;
  const locale = settings?.default_language || "en-IN";
  const timezone = dateOnly ? "UTC" : (settings?.timezone || undefined);
  const format = settings?.date_format || "dd MMM yyyy";
  try {
    const parts = new Intl.DateTimeFormat(locale, {
      day: "2-digit",
      month: format === "dd MMM yyyy" ? "short" : "2-digit",
      year: "numeric",
      timeZone: timezone,
    }).formatToParts(d);
    const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
    if (format === "MM/dd/yyyy") return `${values.month}/${values.day}/${values.year}`;
    if (format === "yyyy-MM-dd") return `${values.year}-${values.month}-${values.day}`;
    return `${Number(values.day)} ${values.month} ${values.year}`;
  } catch {
    return new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(d);
  }
}

export const DEFAULT_TIMEZONE = "Asia/Kolkata";

/** The workspace's timezone (Settings > Region and currency), Asia/Kolkata by default. */
export function workspaceTimezone() {
  return currentSettings().timezone || DEFAULT_TIMEZONE;
}

/** The calendar date ("yyyy-MM-dd") of an instant in a timezone. */
export function dateInTimezone(instant = new Date(), timezone = workspaceTimezone()) {
  const read = (zone) => {
    const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
      timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit",
    }).formatToParts(instant).map(({ type, value }) => [type, value]));
    return `${parts.year}-${parts.month}-${parts.day}`;
  };
  try {
    return read(timezone);
  } catch {
    // An invalid timezone falls back to the default, never to UTC.
    return read(DEFAULT_TIMEZONE);
  }
}

/**
 * Today's date ("yyyy-MM-dd") in the workspace timezone. toISOString() would
 * give the UTC date, which in India is still yesterday until 05:30.
 */
export function todayISO(now = new Date()) {
  return dateInTimezone(now);
}

/** This month ("yyyy-MM") in the workspace timezone. */
export function monthISO(now = new Date()) {
  return todayISO(now).slice(0, 7);
}

/** A "yyyy-MM-dd" date moved by whole days, in UTC so it never shifts with the browser. */
export function addDaysISO(iso, days) {
  const [year, month, day] = String(iso).slice(0, 10).split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day + Number(days || 0))).toISOString().slice(0, 10);
}

/** A "yyyy-MM" month moved by whole months. */
export function addMonthsISO(month, months) {
  const [year, monthNumber] = String(month).split("-").map(Number);
  return new Date(Date.UTC(year, monthNumber - 1 + Number(months || 0), 1)).toISOString().slice(0, 7);
}

/** Is a "yyyy-MM-dd" (or full timestamp) date before today in the workspace? */
export function isBeforeToday(date, today = todayISO()) {
  return Boolean(date) && String(date).slice(0, 10) < today;
}

export function nowISO() {
  return new Date().toISOString();
}