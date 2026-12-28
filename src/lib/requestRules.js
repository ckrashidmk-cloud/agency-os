// Request rules with no database access, so any page or count can use them.

export const REQUEST_LINKS_MIGRATION = "20270113000000_request_links.sql";
export const REQUEST_FILE_BUCKET = "agency-customer-files";
export const MAX_FILES = 10;
export const MAX_FILE_BYTES = 20 * 1024 * 1024;
export const NOT_WORKING = "This link isn't working. Please ask us for a new one.";
// What the file picker offers. The server checks each file's real content.
export const FILE_ACCEPT = "image/*,.heic,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv,audio/*,.m4a,video/*,.mov";

export const SOURCE_LABELS = { link: "From WhatsApp link", whatsapp: "From WhatsApp", portal: "From the portal" };

export function sourceLabel(job) {
  if (job?.source && SOURCE_LABELS[job.source]) return SOURCE_LABELS[job.source];
  return job?.created_by ? SOURCE_LABELS.portal : "";
}

/** Files the person chose, checked before anything is sent. Returns an error message or "". */
export function fileProblem(files) {
  if (files.length > MAX_FILES) return `You can send up to ${MAX_FILES} files with one request.`;
  if (files.some((file) => file.size > MAX_FILE_BYTES)) return "Each file must be 20 MB or smaller.";
  return "";
}

/** A request that has just arrived and no one has acted on: for Needs attention. */
export function isNewClientRequest(job) {
  // The same as the "New" tab on Client requests and the menu count: sent, nothing decided yet.
  return job?.status === "submitted" && !job.project_id;
}
