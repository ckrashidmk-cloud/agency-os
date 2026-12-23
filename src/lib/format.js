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

export function todayISO() {
  return new Date().toISOString().slice(0, 10);
}

export function nowISO() {
  return new Date().toISOString();
}