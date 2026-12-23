// Links for a client's contact details. Each returns "" when the value cannot be used.

export function mailHref(email) {
  const value = String(email || "").trim();
  return value.includes("@") ? `mailto:${value}` : "";
}

/** tel: link keeping a leading + and the digits. */
export function phoneHref(phone) {
  const value = String(phone || "").trim();
  const digits = value.replace(/\D/g, "");
  if (digits.length < 5) return "";
  return `tel:${value.startsWith("+") ? "+" : ""}${digits}`;
}

/**
 * wa.me link. WhatsApp needs the full international number without + or leading 00,
 * so the number must already include its country code.
 */
export function whatsappHref(number) {
  let digits = String(number || "").replace(/\D/g, "");
  if (digits.startsWith("00")) digits = digits.slice(2);
  return digits.length >= 8 ? `https://wa.me/${digits}` : "";
}

/** Website link; adds https:// when no scheme was typed. Only http(s) links are allowed. */
export function websiteHref(website) {
  const value = String(website || "").trim();
  if (!value) return "";
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(value) ? value : `https://${value}`;
  try {
    const url = new URL(withScheme);
    return ["http:", "https:"].includes(url.protocol) ? url.href : "";
  } catch {
    return "";
  }
}

/** The website without the scheme or a trailing slash, for display. */
export function websiteLabel(website) {
  return String(website || "").trim().replace(/^https?:\/\//i, "").replace(/\/$/, "");
}
