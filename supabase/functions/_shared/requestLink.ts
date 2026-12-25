// The public request link: what it accepts and what it answers.
// Kept free of Deno APIs so the tests can run it. index.ts wires it to Supabase.
//
// The link can only SEND. Every answer is one of:
//   info:  { valid, agency_name, logo_url }  (name and logo only when valid)
//   start: { session_id }
//   file:  { ok: true }
//   send:  { ok: true }
// or { error }. A wrong, old or turned-off code always gets NOT_WORKING.
// The client is always found from the code by the database; a client id sent
// by the page is never read.

export const NOT_WORKING = "This link isn't working. Please ask us for a new one.";
export const LIMIT_REACHED = "Too many requests from this link just now. Please try again later, or message us on WhatsApp.";
export const WRONG_TYPE = "This file type can't be sent. Send photos, PDFs, documents, audio or video.";
export const TOO_BIG = "Each file must be 20 MB or smaller.";
export const TOO_MANY = "You can send up to 10 files with one request.";
export const NOTHING_TO_SEND = "Write what you need, or add a file or voice note.";
export const SEND_FAILED = "We couldn't send this. Please try again.";

export const MAX_FILE_BYTES = 20 * 1024 * 1024;
export const MAX_FILES = 10;
export const MAX_MESSAGE = 10000;
export const BUCKET = "agency-customer-files";

const CODE = /^[0-9a-f]{64}$/;
const SESSION = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export type DetectedType = { contentType: string; ext: string; kind: "image" | "pdf" | "document" | "audio" | "video" };

function ascii(bytes: Uint8Array, start: number, length: number) {
  return String.fromCharCode(...bytes.subarray(start, start + length));
}

function extensionOf(name: string) {
  const match = /\.([a-z0-9]{1,5})$/i.exec(name || "");
  return match ? match[1].toLowerCase() : "";
}

/**
 * The real type of a file, from its first bytes. The name and the type the
 * browser declared only choose between formats that share a container (an
 * Office file is a zip; audio and video share MP4 and WebM). Anything else,
 * including SVG, HTML and programs, is refused (null).
 */
export function detectFileType(bytes: Uint8Array, name: string, declared = ""): DetectedType | null {
  if (!bytes || bytes.length < 4) return null;
  const ext = extensionOf(name);
  const saysAudio = declared.startsWith("audio/");
  const b = bytes;

  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { contentType: "image/jpeg", ext: "jpg", kind: "image" };
  if (b[0] === 0x89 && ascii(b, 1, 3) === "PNG") return { contentType: "image/png", ext: "png", kind: "image" };
  if (ascii(b, 0, 4) === "GIF8") return { contentType: "image/gif", ext: "gif", kind: "image" };
  if (ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 4) === "WEBP") return { contentType: "image/webp", ext: "webp", kind: "image" };
  if (ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 4) === "WAVE") return { contentType: "audio/wav", ext: "wav", kind: "audio" };
  if (ascii(b, 0, 5) === "%PDF-") return { contentType: "application/pdf", ext: "pdf", kind: "pdf" };
  if (ascii(b, 0, 4) === "OggS") return { contentType: "audio/ogg", ext: "ogg", kind: "audio" };

  if (ascii(b, 4, 4) === "ftyp") {
    const brand = ascii(b, 8, 4);
    if (["heic", "heix", "hevc", "hevx", "mif1", "msf1"].includes(brand)) return { contentType: "image/heic", ext: "heic", kind: "image" };
    if (brand === "M4A " || brand === "M4B ") return { contentType: "audio/mp4", ext: "m4a", kind: "audio" };
    if (brand === "qt  ") return { contentType: "video/quicktime", ext: "mov", kind: "video" };
    if (ext === "m4a" || saysAudio) return { contentType: "audio/mp4", ext: "m4a", kind: "audio" };
    return { contentType: "video/mp4", ext: "mp4", kind: "video" };
  }
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) {
    if (saysAudio || ext === "weba") return { contentType: "audio/webm", ext: "webm", kind: "audio" };
    return { contentType: "video/webm", ext: "webm", kind: "video" };
  }
  if (b[0] === 0xff && (b[1] & 0xf6) === 0xf0) return { contentType: "audio/aac", ext: "aac", kind: "audio" };
  if (ascii(b, 0, 3) === "ID3" || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)) return { contentType: "audio/mpeg", ext: "mp3", kind: "audio" };

  if (b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04) {
    const office: Record<string, string> = {
      docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    };
    return office[ext] ? { contentType: office[ext], ext, kind: "document" } : null;
  }
  if (b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0) {
    const office: Record<string, string> = { doc: "application/msword", xls: "application/vnd.ms-excel", ppt: "application/vnd.ms-powerpoint" };
    return office[ext] ? { contentType: office[ext], ext, kind: "document" } : null;
  }
  if (ext === "txt" || ext === "csv") {
    const sample = b.subarray(0, 8192);
    if (sample.includes(0)) return null;
    try {
      // stream: a character cut at the end of the sample is not an error.
      new TextDecoder("utf-8", { fatal: true }).decode(sample, { stream: sample.length < b.length });
    } catch {
      return null;
    }
    return { contentType: ext === "csv" ? "text/csv" : "text/plain", ext, kind: "document" };
  }
  return null;
}

/** A safe file name, with the extension of its real type. */
export function safeFileName(name: string, ext: string) {
  const base = String(name || "file").replace(/\.[a-z0-9]{1,5}$/i, "").replace(/[^a-zA-Z0-9_-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 80) || "file";
  return `${base}.${ext}`;
}

/** The request's title: the message's first words. Same rule as src/lib/requestTitle.js. */
export function titleFromMessage(message: string, { hasVoice = false, hasFiles = false } = {}) {
  const words = String(message || "").replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  if (!words.length) return hasVoice ? "Voice note request" : hasFiles ? "Request with files" : "New request";
  let title = words.slice(0, 8).join(" ");
  if (title.length > 80) title = `${title.slice(0, 79).trimEnd()}…`;
  else if (words.length > 8) title = `${title}…`;
  return title;
}

export type StoredFile = { name: string; metadata?: { size?: number; mimetype?: string } | null };

export type Deps = {
  rpc: (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { message?: string } | null }>;
  upload: (path: string, bytes: Uint8Array, contentType: string) => Promise<{ error: { message?: string } | null }>;
  list: (folder: string) => Promise<{ data: StoredFile[] | null; error: { message?: string } | null }>;
  remove: (paths: string[]) => Promise<unknown>;
  randomId: () => string;
  now: () => number;
};

export type Input = {
  action?: string;
  code?: string;
  session_id?: string;
  message?: string;
  needed_by?: string;
  voice_note?: boolean;
  file?: { name: string; type: string; size: number; bytes: Uint8Array } | null;
};

export type Answer = { status: number; body: Record<string, unknown> };

const notWorking: Answer = { status: 404, body: { error: NOT_WORKING } };
const failed = (status: number, error: string): Answer => ({ status, body: { error } });

/** Files already stored for a request, as attachment records. */
async function storedFiles(deps: Deps, jobId: string) {
  const folder = `${jobId}/link`;
  const { data, error } = await deps.list(folder);
  if (error) throw new Error("list");
  return (data || [])
    .filter((item) => item?.name && !item.name.startsWith("."))
    .map((item) => {
      const shown = item.name.replace(/^\d+-[0-9a-f]{8}-/, "");
      const contentType = item.metadata?.mimetype || "application/octet-stream";
      return {
        key: `${folder}/${item.name}`,
        name: shown,
        size: Number(item.metadata?.size || 0),
        content_type: contentType,
        voice_note: shown.startsWith("voice-note.") && contentType.startsWith("audio/"),
      };
    });
}

/**
 * Unfinished uploads older than a day: their files are deleted (best effort).
 * The database hands over at most 20 sessions at a time and keeps the rest for
 * the next start, so every one it hands over is cleaned here.
 */
async function cleanUp(deps: Deps) {
  try {
    const { data } = await deps.rpc("request_link_take_stale_sessions", {});
    for (const jobId of Array.isArray(data) ? data : []) {
      const files = await storedFiles(deps, String(jobId)).catch(() => []);
      if (files.length) await deps.remove(files.map((file) => file.key));
    }
  } catch {
    // Cleaning up never stops a request.
  }
}

export async function handleRequestLink(input: Input, deps: Deps): Promise<Answer> {
  const code = String(input.code || "");
  if (!CODE.test(code)) {
    return input.action === "info" ? { status: 200, body: { valid: false } } : notWorking;
  }

  if (input.action === "info") {
    const { data, error } = await deps.rpc("request_link_info", { link_code: code });
    if (error) return failed(503, SEND_FAILED);
    const row = (Array.isArray(data) ? data[0] : data) as { valid?: boolean; agency_name?: string; logo_url?: string } | null;
    if (!row?.valid) return { status: 200, body: { valid: false } };
    return { status: 200, body: { valid: true, agency_name: String(row.agency_name || ""), logo_url: String(row.logo_url || "") } };
  }

  if (input.action === "start") {
    await cleanUp(deps);
    const { data, error } = await deps.rpc("request_link_start", { link_code: code });
    if (error) return failed(503, SEND_FAILED);
    const row = (Array.isArray(data) ? data[0] : data) as { session_id?: string; error?: string } | null;
    if (row?.error === "limit") return failed(429, LIMIT_REACHED);
    if (!row?.session_id) return notWorking;
    return { status: 200, body: { session_id: row.session_id } };
  }

  const sessionId = String(input.session_id || "");
  if (!SESSION.test(sessionId)) return notWorking;

  if (input.action === "file") {
    const file = input.file;
    if (!file || !file.bytes) return failed(400, WRONG_TYPE);
    if (file.size > MAX_FILE_BYTES || file.bytes.length > MAX_FILE_BYTES) return failed(413, TOO_BIG);
    const type = detectFileType(file.bytes, file.name, file.type);
    if (!type || (input.voice_note && type.kind !== "audio")) return failed(415, WRONG_TYPE);
    const { data: jobId, error } = await deps.rpc("request_link_file_slot", { target_session: sessionId, link_code: code });
    if (error) return failed(503, SEND_FAILED);
    if (!jobId) {
      // Either the session is not usable, or it already holds ten files.
      const { data: stillOpen } = await deps.rpc("request_link_session_job", { target_session: sessionId, link_code: code });
      return stillOpen ? failed(400, TOO_MANY) : notWorking;
    }
    const name = input.voice_note ? `voice-note.${type.ext}` : safeFileName(file.name, type.ext);
    const path = `${jobId}/link/${deps.now()}-${deps.randomId().replace(/-/g, "").slice(0, 8)}-${name}`;
    const upload = await deps.upload(path, file.bytes, type.contentType);
    if (upload.error) return failed(503, SEND_FAILED);
    return { status: 200, body: { ok: true } };
  }

  if (input.action === "send") {
    const message = String(input.message || "").trim();
    const neededBy = String(input.needed_by || "");
    if (message.length > MAX_MESSAGE) return failed(400, `Keep the message under ${MAX_MESSAGE} characters.`);
    if (neededBy && !DATE.test(neededBy)) return failed(400, "Choose a valid date.");
    const { data: jobId, error } = await deps.rpc("request_link_session_job", { target_session: sessionId, link_code: code });
    if (error) return failed(503, SEND_FAILED);
    if (!jobId) return notWorking;
    let files;
    try {
      files = await storedFiles(deps, String(jobId));
    } catch {
      return failed(503, SEND_FAILED);
    }
    if (!message && !files.length) return failed(400, NOTHING_TO_SEND);
    if (files.length > MAX_FILES) return failed(400, TOO_MANY);
    const title = titleFromMessage(message, { hasVoice: files.some((file) => file.voice_note), hasFiles: files.length > 0 });
    const finish = await deps.rpc("request_link_finish", {
      target_session: sessionId, link_code: code, title, message, needed_by: neededBy, files,
    });
    if (finish.error) return failed(503, SEND_FAILED);
    if (finish.data === "limit") return failed(429, LIMIT_REACHED);
    if (finish.data === "invalid") return notWorking;
    if (finish.data) return failed(400, SEND_FAILED);
    return { status: 200, body: { ok: true } };
  }

  return notWorking;
}
