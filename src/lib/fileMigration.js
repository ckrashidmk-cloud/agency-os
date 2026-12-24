import { db } from "@/lib/dataClient";
import { requireSupabase } from "@/lib/supabaseClient";
import { BRANDING_BUCKET, LEGACY_BUCKET, PRIVATE_BUCKET, fileRef, isFileRef, legacyPath, refPath } from "@/lib/fileStorage";

/**
 * Step 2 and 3 of moving files out of the public agency-assets bucket:
 * copy each old file into the new bucket (on the server, no download), point the
 * record at the copy, and check that every new file opens. Originals are never
 * deleted, and each record keeps its old link in legacy_file_urls (new value -> old
 * link), so a move can be undone.
 */

export const BRANDING_FIELDS = [
  { field: "logo_url", label: "Logo" },
  { field: "collapsed_logo_url", label: "Collapsed logo" },
  { field: "favicon_url", label: "Favicon" },
  { field: "login_bg_url", label: "Login background" },
];

export const KIND_LABELS = {
  account: "Account photos",
  branding: "Branding images",
  task: "Task attachments",
  media: "Post media",
  client: "Client logos",
  staff: "Staff photos",
  receipt: "Expense receipts",
  typed: "Links typed into posts",
};

const readArray = (value) => {
  if (Array.isArray(value)) return value;
  try {
    const parsed = JSON.parse(value || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

const baseName = (path) => path.split("/").pop() || "file";

/**
 * Every record field that still points at a file in the old bucket.
 * Items with movable: false (links typed by hand into posts) are counted, not moved.
 * @returns {{ key, kind, entity, recordId, field, url, path, name, movable }[]}
 */
export function findOldFiles({ tasks = [], mediaAssets = [], clients = [], users = [], expenses = [], posts = [], settings = null, accounts = [] }) {
  const items = [];
  const add = (item) => {
    const path = legacyPath(item.url);
    if (path) items.push({ movable: true, ...item, path, name: item.name || baseName(path), key: `${item.entity}:${item.recordId}:${item.field}:${item.url}` });
  };
  // Account photos first: moving one also updates the person's User record (a database trigger).
  const accountUrls = new Set();
  for (const account of accounts) {
    if (legacyPath(account.avatar_url)) accountUrls.add(account.avatar_url);
    add({ kind: "account", entity: "account", recordId: account.user_id, field: "avatar_url", url: account.avatar_url, name: account.display_name });
  }
  if (settings?.id) {
    for (const { field, label } of BRANDING_FIELDS) add({ kind: "branding", entity: "WorkspaceSettings", recordId: settings.id, field, url: settings[field], name: label });
  }
  for (const task of tasks) {
    for (const attachment of readArray(task.attachments_json)) {
      add({ kind: "task", entity: "Task", recordId: task.id, field: "attachments_json", url: attachment?.url, name: attachment?.name });
    }
  }
  for (const asset of mediaAssets) add({ kind: "media", entity: "MediaAsset", recordId: asset.id, field: "file_url", url: asset.file_url, name: asset.file_name });
  for (const client of clients) add({ kind: "client", entity: "Client", recordId: client.id, field: "logo_url", url: client.logo_url, name: client.company_name });
  for (const user of users) {
    if (!accountUrls.has(user.profile_photo_url)) add({ kind: "staff", entity: "User", recordId: user.id, field: "profile_photo_url", url: user.profile_photo_url, name: user.full_name });
  }
  for (const expense of expenses) add({ kind: "receipt", entity: "Expense", recordId: expense.id, field: "receipt_file_uri", url: expense.receipt_file_uri, name: expense.description });
  for (const post of posts) add({ kind: "typed", entity: "SocialPost", recordId: post.id, field: "cover_image_url", url: post.cover_image_url, name: post.title, movable: false });
  return items;
}

/** Count items by kind, in a fixed order. */
export function countByKind(items) {
  return Object.keys(KIND_LABELS)
    .map((kind) => ({ kind, label: KIND_LABELS[kind], count: items.filter((item) => item.kind === kind).length }))
    .filter((row) => row.count > 0);
}

/** Where the copy goes. Fixed for each old file, so running again finds the copy already there. */
export function destinationFor(item, adminId) {
  if (item.kind === "branding") return { bucket: BRANDING_BUCKET, path: `branding/legacy-${baseName(item.path)}` };
  if (item.kind === "account") return { bucket: PRIVATE_BUCKET, path: `account/${item.recordId}/${adminId}/legacy-${baseName(item.path)}` };
  return { bucket: PRIVATE_BUCKET, path: `${item.entity}/${item.recordId}/${adminId}/legacy-${baseName(item.path)}` };
}

const alreadyThere = (error) => /exist|duplicate/i.test(`${error?.message || ""} ${error?.error || ""}`) || String(error?.statusCode) === "409";

/** The value the record should hold after the move. */
function newValue(client, destination) {
  return destination.bucket === BRANDING_BUCKET
    ? client.storage.from(BRANDING_BUCKET).getPublicUrl(destination.path).data.publicUrl
    : fileRef(destination.path);
}

/** Point the record at the copy, if it still holds the old link. Keeps the old link in legacy_file_urls. */
async function updateRecord(client, item, value) {
  if (item.entity === "account") {
    const { error } = await client.rpc("admin_set_account_photo", { target_user_id: item.recordId, photo_reference: value });
    if (error) throw error;
    return;
  }
  const record = await db.entities[item.entity].get(item.recordId);
  if (!record) throw new Error("The record no longer exists.");
  const legacy = { ...(record.legacy_file_urls || {}), [value]: item.url };
  if (item.field === "attachments_json") {
    const attachments = readArray(record.attachments_json);
    if (!attachments.some((attachment) => attachment?.url === item.url)) return; // Already changed.
    const next = attachments.map((attachment) => (attachment?.url === item.url ? { ...attachment, url: value } : attachment));
    await db.entities[item.entity].update(item.recordId, { attachments_json: JSON.stringify(next), legacy_file_urls: legacy });
    return;
  }
  if (record[item.field] !== item.url) return; // Changed since the scan: leave it.
  await db.entities[item.entity].update(item.recordId, { [item.field]: value, legacy_file_urls: legacy });
}

/**
 * Copy one old file and point its record at the copy. Safe to repeat.
 * @returns {{ value: string }} what the record now holds
 */
export async function moveOldFile(item, { adminId }) {
  if (!item.movable) throw new Error("This link was typed by hand. Replace it in the post.");
  const client = requireSupabase();
  const destination = destinationFor(item, adminId);
  const { error } = await client.storage.from(LEGACY_BUCKET).copy(item.path, destination.path, { destinationBucket: destination.bucket });
  if (error && !alreadyThere(error)) {
    throw Object.assign(new Error(/not.?found/i.test(error.message || "") ? "The original file is missing." : error.message || "The file could not be copied."), { cause: error });
  }
  const value = newValue(client, destination);
  await updateRecord(client, item, value);
  return { value };
}

/**
 * Move every movable item, one at a time. Failures are listed; their records are not changed.
 * @returns {{ moved: number, failed: { item, message }[] }}
 */
export async function moveOldFiles(items, { adminId, onProgress = () => {} }) {
  let moved = 0;
  const failed = [];
  const movable = items.filter((item) => item.movable);
  for (const [index, item] of movable.entries()) {
    try {
      await moveOldFile(item, { adminId });
      moved += 1;
    } catch (error) {
      failed.push({ item, message: error?.message || "The file could not be moved." });
    }
    onProgress(index + 1, movable.length);
  }
  return { moved, failed };
}

/** Every stored file reference in the records, with where it is. */
export function storedFiles(lists) {
  const files = [];
  const add = (kind, value, name) => {
    if (isFileRef(value)) files.push({ kind, bucket: PRIVATE_BUCKET, path: refPath(value), name });
    const branding = typeof value === "string" && /\/storage\/v1\/object\/public\/agency-branding\/([^?#]+)/.exec(value);
    if (branding) files.push({ kind, bucket: BRANDING_BUCKET, path: decodeURIComponent(branding[1]), name });
  };
  for (const account of lists.accounts || []) add("account", account.avatar_url, account.display_name);
  if (lists.settings) for (const { field, label } of BRANDING_FIELDS) add("branding", lists.settings[field], label);
  for (const task of lists.tasks || []) for (const attachment of readArray(task.attachments_json)) add("task", attachment?.url, attachment?.name);
  for (const asset of lists.mediaAssets || []) add("media", asset.file_url, asset.file_name);
  for (const client of lists.clients || []) add("client", client.logo_url, client.company_name);
  for (const user of lists.users || []) add("staff", user.profile_photo_url, user.full_name);
  for (const expense of lists.expenses || []) add("receipt", expense.receipt_file_uri, expense.description);
  return files;
}

/**
 * Step 3: are all records moved, and does every new file open?
 * Signs each file (in groups of 100) as the admin: a missing file fails to sign.
 * @returns {{ oldLeft: number, checked: number, missing: object[], ready: boolean }}
 */
export async function checkFiles(lists) {
  const client = requireSupabase();
  const oldLeft = findOldFiles(lists).length;
  const files = storedFiles(lists);
  const missing = [];
  for (const bucket of [PRIVATE_BUCKET, BRANDING_BUCKET]) {
    const inBucket = files.filter((file) => file.bucket === bucket);
    for (let start = 0; start < inBucket.length; start += 100) {
      const group = inBucket.slice(start, start + 100);
      const { data, error } = await client.storage.from(bucket).createSignedUrls(group.map((file) => file.path), 60);
      if (error) throw error;
      group.forEach((file, index) => {
        if (!data?.[index] || data[index].error || !data[index].signedUrl) missing.push(file);
      });
    }
  }
  return { oldLeft, checked: files.length, missing, ready: oldLeft === 0 && missing.length === 0 };
}
