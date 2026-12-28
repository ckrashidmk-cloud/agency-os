// Quick request links, pasted WhatsApp requests and the shared request rules.
import { db } from "@/lib/dataClient";
import { requireSupabase } from "@/lib/supabaseClient";
import { whatsappHref } from "@/lib/contactLinks";
import { titleFromMessage } from "@/lib/requestTitle";

export {
  REQUEST_LINKS_MIGRATION, REQUEST_FILE_BUCKET, MAX_FILES, MAX_FILE_BYTES, NOT_WORKING, FILE_ACCEPT,
  SOURCE_LABELS, sourceLabel, fileProblem, isNewClientRequest,
} from "@/lib/requestRules";
import { REQUEST_FILE_BUCKET, fileProblem } from "@/lib/requestRules";

export function requestLinkUrl(code, origin = window.location.origin) {
  return `${origin.replace(/\/$/, "")}/r/${code}`;
}

/** wa.me link with the short message and the link; to the client's WhatsApp number when it has one. */
export function requestLinkWhatsappUrl(client, url, agencyName) {
  const who = String(client?.contact_person || "").trim().split(/\s+/)[0];
  const agency = String(agencyName || "").trim();
  const text = `${who ? `Hi ${who}` : "Hi"}, you can send us new work here, with photos, files or a voice note: ${url}${agency ? `\n${agency}` : ""}`;
  const base = whatsappHref(client?.whatsapp_number || client?.phone) || "https://wa.me/";
  return `${base}?text=${encodeURIComponent(text)}`;
}

async function rpc(name, args) {
  const { data, error } = await requireSupabase().rpc(name, args);
  if (error) throw Object.assign(new Error(error.message || "Request link update failed."), { code: error.code });
  return data;
}

// Admin only (the database refuses everyone else).
export const requestLinkAdmin = {
  async get(clientId) {
    const rows = await rpc("admin_request_link", { target_client_id: clientId });
    const row = Array.isArray(rows) ? rows[0] : rows;
    return { code: row?.code || "", enabled: row?.enabled !== false };
  },
  makeNew: (clientId) => rpc("admin_new_request_link", { target_client_id: clientId }),
  setEnabled: (clientId, on) => rpc("admin_set_request_link_enabled", { target_client_id: clientId, turn_on: on }),
  /** { [clientId]: enabled } for the links made so far. */
  async states() {
    const { data, error } = await requireSupabase().from("client_request_links").select("client_id, enabled");
    if (error) throw error;
    return Object.fromEntries((data || []).map((row) => [row.client_id, row.enabled]));
  },
};

async function callLink(body) {
  const { data, error } = await requireSupabase().functions.invoke("request-link", { body, timeout: 120000 });
  if (error) {
    let message = "";
    const response = error.context;
    if (response && typeof response.clone === "function") {
      try {
        message = (await response.clone().json())?.error || "";
      } catch {
        message = "";
      }
    }
    throw new Error(message || "We couldn't send this. Check your connection and try again.");
  }
  if (data?.error) throw new Error(data.error);
  return data || {};
}

// The public link page. It only ever sends.
export const requestLinkPublic = {
  info: (code) => callLink({ action: "info", code }),
  async send(code, { message, neededBy, files = [], voice = null }) {
    const { session_id: sessionId } = await callLink({ action: "start", code });
    const all = [...files.map((file) => ({ file, voice: false })), ...(voice ? [{ file: voice, voice: true }] : [])];
    for (const item of all) {
      const form = new FormData();
      form.append("action", "file");
      form.append("code", code);
      form.append("session_id", sessionId);
      form.append("voice_note", item.voice ? "true" : "false");
      form.append("file", item.file, item.file.name);
      await callLink(form);
    }
    return callLink({ action: "send", code, session_id: sessionId, message, needed_by: neededBy || "" });
  },
};

function safeFileName(name) {
  return String(name || "file").replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 120) || "file";
}

/**
 * Our team adds a request pasted from WhatsApp: submitted, marked "From WhatsApp",
 * with who added it. Files go to the private customer files, under the request.
 */
export async function createPastedRequest({ client, message, neededBy = "", files = [], voice = null, userId, workspaceCurrency = "INR" }) {
  const text = String(message || "").trim();
  if (!client?.id) throw new Error("Choose the client.");
  if (!text && !files.length && !voice) throw new Error("Paste the message, or add a file or voice note.");
  const problem = fileProblem([...files, ...(voice ? [voice] : [])]);
  if (problem) throw new Error(problem);
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const job = await db.entities.JobRequest.create({
    id,
    client_id: client.id,
    created_by: "",
    added_by: userId,
    source: "whatsapp",
    status: "submitted",
    submitted_at: now,
    title: titleFromMessage(text, { hasVoice: Boolean(voice), hasFiles: files.length > 0 }),
    service_id: "",
    service_type: "",
    description: text,
    budget_amount: null,
    deadline: neededBy || "",
    attachments: [],
    currency: client.currency || workspaceCurrency || "INR",
    quote_decision: "pending",
  });
  const all = [...files.map((file) => ({ file, voice: false })), ...(voice ? [{ file: voice, voice: true }] : [])];
  if (!all.length) return job;
  const storage = requireSupabase().storage.from(REQUEST_FILE_BUCKET);
  const attachments = [];
  for (const { file, voice: isVoice } of all) {
    const path = `${job.id}/${userId}/${crypto.randomUUID()}-${safeFileName(file.name)}`;
    const { error } = await storage.upload(path, file, { contentType: file.type || "application/octet-stream", upsert: false, cacheControl: "3600" });
    if (error) throw Object.assign(new Error(`The request was saved, but "${file.name}" could not be uploaded. Ask the client to send that file by the request link.`), { saved: true });
    attachments.push({ key: path, name: file.name, size: file.size, content_type: file.type || "application/octet-stream", ...(isVoice ? { voice_note: true } : {}) });
  }
  return db.entities.JobRequest.update(job.id, { attachments });
}

export async function signedRequestFileUrl(key, expiresIn = 3600) {
  const { data, error } = await requireSupabase().storage.from(REQUEST_FILE_BUCKET).createSignedUrl(key, expiresIn);
  if (error) throw error;
  return data.signedUrl;
}
