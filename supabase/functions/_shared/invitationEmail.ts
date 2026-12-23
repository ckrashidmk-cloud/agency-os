// HTML for invitation emails: the message, an "Accept invitation" button, and the full
// link below it as a clickable fallback. Every value is escaped. The plain-text version
// of each email is built separately by the caller and is not changed here.

export function escapeHtml(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
    "'": "&#39;",
  })[character] || character);
}

/** Plain text as HTML paragraphs: blank lines split paragraphs, single newlines become <br>. */
export function textToHtml(text: string): string {
  return String(text ?? "")
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean)
    .map((paragraph) => `<p style="margin:0 0 16px">${escapeHtml(paragraph).replace(/\n/g, "<br>")}</p>`)
    .join("");
}

/**
 * Removes the invitation link from template text, for the HTML version only, where the
 * button and the fallback link replace it. "Accept your invitation: <url>" becomes
 * "Accept your invitation".
 */
export function withoutLink(text: string, url: string): string {
  if (!url) return text;
  return String(text ?? "")
    .split(url)
    .map((part, index, parts) => (index < parts.length - 1 ? part.replace(/[ \t]*:?[ \t]*$/, "") : part))
    .join("")
    .replace(/[ \t]+\n/g, "\n")
    .trim();
}

/** Only http(s) links may become a button. Anything else is refused, never rendered. */
function safeLink(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("The invitation link is not a valid URL.");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("The invitation link must use http or https.");
  }
  return url; // validated, sent exactly as the auth provider issued it
}

export function invitationEmailHtml({
  intro,
  url,
  outro = "",
  buttonLabel = "Accept invitation",
}: {
  intro: string;
  url: string;
  outro?: string;
  buttonLabel?: string;
}): string {
  const href = escapeHtml(safeLink(url));
  return [
    `<div style="max-width:560px;font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#111827">`,
    textToHtml(intro),
    `<table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:8px 0 24px"><tr>`,
    `<td style="border-radius:6px;background:#111827">`,
    `<a href="${href}" target="_blank" rel="noopener noreferrer" style="display:inline-block;padding:12px 24px;font-size:16px;font-weight:bold;color:#ffffff;text-decoration:none;border-radius:6px">${escapeHtml(buttonLabel)}</a>`,
    `</td></tr></table>`,
    `<p style="margin:0 0 16px;font-size:13px;color:#4b5563">If the button does not work, copy this link into your browser:<br>`,
    `<a href="${href}" target="_blank" rel="noopener noreferrer" style="color:#2563eb;word-break:break-all">${href}</a></p>`,
    textToHtml(outro),
    `</div>`,
  ].join("");
}
