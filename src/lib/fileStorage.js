import { requireSupabase } from "@/lib/supabaseClient";

/**
 * Where files live.
 *  - agency-files (private): every file except branding images. A file sits under
 *    its record: <record type>/<record id>/<uploader id>/<file>; account photos
 *    under account/<user id>/<user id>/<file>. Records store a reference
 *    ("storage:agency-files/<path>"), never a link, and screens sign it.
 *  - agency-branding (public): logo, collapsed logo, favicon, login background.
 *  - agency-assets (old, public until the last step): existing links keep working.
 */
export const PRIVATE_BUCKET = "agency-files";
export const BRANDING_BUCKET = "agency-branding";
export const LEGACY_BUCKET = "agency-assets";
export const PRIVATE_FILES_MIGRATION = "20270111000000_private_files.sql";

/** Record types whose files are private. The migration's private_file_entity() lists the same. */
export const PRIVATE_FILE_ENTITIES = ["Task", "MediaAsset", "Client", "User", "Expense"];

/** Images on screen: 1 hour, renewed a minute before it runs out. Files opened or downloaded: 10 minutes. */
export const DISPLAY_SECONDS = 3600;
export const OPEN_SECONDS = 600;

const REF_PREFIX = `storage:${PRIVATE_BUCKET}/`;

export const fileRef = (path) => `${REF_PREFIX}${path}`;
export const isFileRef = (value) => typeof value === "string" && value.startsWith(REF_PREFIX);

/** The path inside agency-files, or null when the value is not a private reference. */
export function refPath(value) {
  return isFileRef(value) ? value.slice(REF_PREFIX.length) : null;
}

/**
 * The path of an old file in agency-assets, from its public link
 * (…/storage/v1/object/public/agency-assets/<path>, with or without ?query)
 * or from a bare stored path (older expense receipts). Null for anything else.
 */
export function legacyPath(value) {
  if (typeof value !== "string" || !value) return null;
  const match = /\/storage\/v1\/object\/(?:public|sign|authenticated)\/agency-assets\/([^?#]+)/.exec(value);
  if (match) return decodeURIComponent(match[1]);
  if (/^[0-9a-f-]{36}\/[^/]/i.test(value) && !/^[a-z]+:/i.test(value)) return value;
  return null;
}

const safeName = (name = "file") => String(name).replace(/[^a-zA-Z0-9._-]/g, "_").slice(-120) || "file";

async function currentUserId(client) {
  const { data, error } = await client.auth.getUser();
  if (error) throw error;
  if (!data?.user?.id) throw new Error("Sign in again to upload files.");
  return data.user.id;
}

/** Path for a new private file of a record. The uploader's id is the third folder, as the storage rule requires. */
export function privatePath({ entity, recordId, userId, name }) {
  if (!PRIVATE_FILE_ENTITIES.includes(entity)) throw new Error(`Files cannot be stored for ${entity} records.`);
  if (!recordId) throw new Error("Save the record before adding files.");
  return `${entity}/${recordId}/${userId}/${crypto.randomUUID()}-${safeName(name)}`;
}

/**
 * Upload a private file for a record.
 * @returns {{ file_url: string, file_key: string, file_name: string }} file_url is the reference to store.
 */
export async function uploadPrivateFile(file, { entity, recordId }) {
  if (!(file instanceof File)) throw new Error("Choose a valid file to upload.");
  const client = requireSupabase();
  const userId = await currentUserId(client);
  const path = privatePath({ entity, recordId, userId, name: file.name });
  const { error } = await client.storage.from(PRIVATE_BUCKET).upload(path, file, {
    cacheControl: "3600",
    contentType: file.type || "application/octet-stream",
    upsert: false,
  });
  if (error) throw error;
  return { file_url: fileRef(path), file_key: path, file_name: file.name };
}

/** Upload your own account photo (private: you and active staff can see it). Returns the reference. */
export async function uploadAccountPhoto(file, userId) {
  const client = requireSupabase();
  const path = `account/${userId}/${userId}/${crypto.randomUUID()}-${safeName(file.name)}`;
  const { error } = await client.storage.from(PRIVATE_BUCKET).upload(path, file, {
    cacheControl: "3600",
    contentType: file.type,
    upsert: false,
  });
  if (error) throw error;
  return fileRef(path);
}

/** Upload a branding image (public). Admins only, by the storage rule. Returns its public link. */
export async function uploadBrandingImage(file) {
  if (!(file instanceof File)) throw new Error("Choose a valid file to upload.");
  const client = requireSupabase();
  const path = `branding/${crypto.randomUUID()}-${safeName(file.name)}`;
  const { error } = await client.storage.from(BRANDING_BUCKET).upload(path, file, {
    cacheControl: "3600",
    contentType: file.type || "image/png",
    upsert: false,
  });
  if (error) throw error;
  return client.storage.from(BRANDING_BUCKET).getPublicUrl(path).data.publicUrl;
}

// --- Signed links -------------------------------------------------------------------

const cache = new Map(); // path -> { url, expires }
const pending = new Map(); // path -> Promise<string>

export function clearSignedUrlCache() {
  cache.clear();
  pending.clear();
}

/**
 * A link that opens the file. Private references get a signed link (cached for
 * screens, renewed a minute before it expires); old public links and other
 * links are returned unchanged. An empty value gives "".
 * Throws when the file is missing or the caller may not open it.
 */
export async function signedUrl(value, { expiresIn = DISPLAY_SECONDS, fresh = false, now = Date.now } = {}) {
  if (!value) return "";
  const path = refPath(value);
  if (!path) return value;
  const cached = cache.get(path);
  if (!fresh && cached && cached.expires - 60_000 > now()) return cached.url;
  if (!fresh && pending.has(path)) return pending.get(path);
  const request = (async () => {
    const { data, error } = await requireSupabase().storage.from(PRIVATE_BUCKET).createSignedUrl(path, expiresIn);
    if (error || !data?.signedUrl) throw Object.assign(new Error("File not available"), { cause: error });
    if (!fresh) cache.set(path, { url: data.signedUrl, expires: now() + expiresIn * 1000 });
    return data.signedUrl;
  })();
  if (!fresh) pending.set(path, request);
  try {
    return await request;
  } finally {
    if (!fresh) pending.delete(path);
  }
}

/**
 * Open a stored file in a new tab with a fresh 10-minute link. The tab is opened
 * first (so pop-up blockers allow it), then pointed at the link.
 */
// "noopener" would make window.open return null, so the opener is cleared by hand.
const openTab = (url) => {
  const tab = window.open(url, "_blank");
  if (tab) tab.opener = null;
  return tab;
};

export async function openStoredFile(value, { openWindow = openTab } = {}) {
  if (!isFileRef(value)) {
    if (!openWindow(value)) throw new Error("Your browser blocked the new tab. Allow pop-ups for this site and try again.");
    return;
  }
  const tab = openWindow("about:blank");
  if (!tab) throw new Error("Your browser blocked the new tab. Allow pop-ups for this site and try again.");
  try {
    tab.location.href = await signedUrl(value, { expiresIn: OPEN_SECONDS, fresh: true });
  } catch (error) {
    tab.close?.();
    throw error;
  }
}
