/**
 * A request's title: the message's first words (at most 8 words, 80 characters).
 * The same rule as titleFromMessage in supabase/functions/_shared/requestLink.ts.
 */
export function titleFromMessage(message, { hasVoice = false, hasFiles = false } = {}) {
  const words = String(message || "").replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  if (!words.length) return hasVoice ? "Voice note request" : hasFiles ? "Request with files" : "New request";
  let title = words.slice(0, 8).join(" ");
  if (title.length > 80) title = `${title.slice(0, 79).trimEnd()}…`;
  else if (words.length > 8) title = `${title}…`;
  return title;
}
