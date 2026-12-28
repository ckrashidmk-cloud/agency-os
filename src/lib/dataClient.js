import { requireSupabase } from "@/lib/supabaseClient";
import { finishedStamp } from "@/lib/taskFinished";
import { uploadBrandingImage, uploadPrivateFile } from "@/lib/fileStorage";

const FILE_BUCKET = "agency-assets";

function sortRecords(records, orderBy) {
  if (!orderBy) return records;
  const descending = orderBy.startsWith("-");
  const field = descending ? orderBy.slice(1) : orderBy;
  return [...records].sort((left, right) => {
    const a = left[field] ?? "";
    const b = right[field] ?? "";
    const result = a < b ? -1 : a > b ? 1 : 0;
    return descending ? -result : result;
  });
}

const OPERATORS = ["$in", "$ne", "$gte", "$lte"];

/**
 * Name and title fields: spaces at the start and end are removed when saved.
 * Captions, notes, descriptions, messages, templates and passwords are never touched.
 */
export const NAME_FIELDS = [
  "name", "title", "company_name", "contact_person", "full_name", "display_name",
  "first_name", "last_name", "client_name", "person_name", "paid_to",
];

export function trimNames(record) {
  const result = { ...record };
  NAME_FIELDS.forEach((field) => {
    if (typeof result[field] === "string") result[field] = result[field].trim();
  });
  return result;
}

/** The same value, whatever the order of keys (the database reorders them). */
function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stable(value[key])]));
  }
  return value;
}
export const sameValue = (a, b) => JSON.stringify(stable(a ?? null)) === JSON.stringify(stable(b ?? null));

/** Raised when someone else changed the same field since the form was opened. */
export class ChangedElsewhereError extends Error {
  constructor(fields, latest) {
    super("This was changed by someone else. Your changes are still in the form: check them and save again.");
    this.name = "ChangedElsewhereError";
    this.code = "changed_elsewhere";
    this.fields = fields;
    this.latest = latest;
  }
}
export const isChangedElsewhere = (error) => error?.code === "changed_elsewhere";

/** A save the database refused although the record had not changed: no permission. */
export class NoPermissionError extends Error {
  constructor() {
    super("You don't have permission to change this.");
    this.name = "NoPermissionError";
    this.code = "no_permission";
  }
}

// After "changed by someone else", the person has seen it: saving the same record
// again saves their values over the latest copy (unless it changes yet again).
const seenLatest = new Map();

// Plain "field equals text or yes/no" conditions that the database can check itself.
// Numbers stay in the browser: the database writes 5.0 and 5 differently as text.
const SAFE_FIELD = /^[A-Za-z_][A-Za-z0-9_]*$/;
function databaseFilters(conditions = {}) {
  return Object.entries(conditions).filter(([field, value]) => SAFE_FIELD.test(field)
    && (typeof value === "string" || typeof value === "boolean"));
}

export function matches(record, conditions = {}) {
  return Object.entries(conditions).every(([field, expected]) => {
    const value = record[field];
    if (expected && typeof expected === "object" && !Array.isArray(expected) && OPERATORS.some((op) => op in expected)) {
      if ("$in" in expected && !(Array.isArray(expected.$in) && expected.$in.includes(value))) return false;
      if ("$ne" in expected && value === expected.$ne) return false;
      if ("$gte" in expected && !(value !== undefined && value !== null && value >= expected.$gte)) return false;
      if ("$lte" in expected && !(value !== undefined && value !== null && value <= expected.$lte)) return false;
      return true;
    }
    return value === expected;
  });
}

function entityApi(entity) {
  async function fetchRecords(conditions = {}) {
    const client = requireSupabase();
    const records = [];
    const pageSize = 1000;
    const filters = databaseFilters(conditions);
    for (let offset = 0; ; offset += pageSize) {
      let query = client
        .from("agency_records")
        .select("record_id,payload")
        .eq("entity", entity);
      // The database narrows the rows; matches() below still checks each one exactly.
      filters.forEach(([field, value]) => {
        query = field === "id" ? query.eq("record_id", String(value)) : query.eq(`payload->>${field}`, String(value));
      });
      // A fixed order, so pages after the first 1,000 neither skip nor repeat rows.
      const { data, error } = await query
        .order("record_id", { ascending: true })
        .range(offset, offset + pageSize - 1);
      if (error) throw error;
      records.push(...(data || []).map(({ record_id, payload }) => ({ ...payload, id: record_id })));
      if (!data || data.length < pageSize) break;
    }
    return records;
  }

  return {
    filter: async (conditions = {}, options = {}) => {
      let rows = (await fetchRecords(conditions)).filter((record) => matches(record, conditions));
      rows = sortRecords(rows, options.orderBy || options.sort);
      if (options.limit) rows = rows.slice(0, options.limit);
      return { items: rows };
    },
    list: async (orderBy, limit) => {
      let rows = sortRecords(await fetchRecords(), orderBy);
      if (limit) rows = rows.slice(0, limit);
      return rows;
    },
    get: async (id) => {
      const client = requireSupabase();
      const { data, error } = await client
        .from("agency_records")
        .select("record_id,payload")
        .eq("entity", entity)
        .eq("record_id", id)
        .maybeSingle();
      if (error) throw error;
      return data ? { ...data.payload, id: data.record_id } : null;
    },
    create: async (input) => {
      const client = requireSupabase();
      const now = new Date().toISOString();
      const record = {
        id: input.id || crypto.randomUUID(),
        created_date: input.created_date || now,
        ...trimNames(input),
      };
      if (entity === "Task") Object.assign(record, finishedStamp(null, record));
      const { data, error } = await client
        .from("agency_records")
        .insert({ entity, record_id: record.id, payload: record })
        .select("record_id,payload")
        .single();
      if (error) throw error;
      return { ...data.payload, id: data.record_id };
    },
    /**
     * Save the fields that changed. `options.base` is the record as it was when the
     * form opened: only fields that differ from it are saved, on top of the latest
     * copy. If someone else changed one of those same fields meanwhile, nothing is
     * saved and ChangedElsewhereError says so. The save only goes through if the
     * record has not changed since it was read; otherwise it reads it again.
     * `options.computed` holds fields worked out from the latest copy (such as an
     * activity log that both people add to), so they never clash.
     */
    update: async (id, patch, options = {}) => {
      const client = requireSupabase();
      const seenKey = `${entity}/${id}`;
      let base = options.base || null;
      // What the person was shown in "changed by someone else": not a clash again.
      const seen = options.base ? seenLatest.get(seenKey) : null;
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const { data: row, error: readError } = await client
          .from("agency_records")
          .select("record_id,payload,updated_at")
          .eq("entity", entity)
          .eq("record_id", id)
          .maybeSingle();
        if (readError) throw readError;
        if (!row) throw new Error(`${entity}/${id} was not found.`);
        const current = { ...row.payload, id: row.record_id };
        if (!base) base = current;
        const changed = Object.keys(patch).filter((field) => field !== "id" && !sameValue(patch[field], base[field]));
        const clashes = changed.filter((field) => !sameValue(current[field], base[field])
          && !sameValue(current[field], patch[field])
          && !(seen && sameValue(current[field], seen[field])));
        if (clashes.length) {
          seenLatest.set(seenKey, current);
          throw new ChangedElsewhereError(clashes, current);
        }
        const toSave = changed.filter((field) => !sameValue(patch[field], current[field]));
        if (!toSave.length) { seenLatest.delete(seenKey); return current; }
        const computed = Object.fromEntries(Object.entries(options.computed || {}).map(([field, make]) => [field, make(current)]));
        const record = {
          ...current,
          ...trimNames(Object.fromEntries(toSave.map((field) => [field, patch[field]]))),
          ...computed,
          id,
          updated_date: new Date().toISOString(),
        };
        // A task made Done records when; reopening it clears that.
        if (entity === "Task") Object.assign(record, finishedStamp(current, record));
        const { data, error } = await client
          .from("agency_records")
          .update({ payload: record, updated_at: new Date().toISOString() })
          .eq("entity", entity)
          .eq("record_id", id)
          .eq("updated_at", row.updated_at)
          .select("record_id,payload")
          .maybeSingle();
        if (error) throw error;
        if (data) { seenLatest.delete(seenKey); return { ...data.payload, id: data.record_id }; }
        // Nothing was saved. If the record is unchanged since it was read, the
        // database refused the save (no permission); otherwise someone else saved
        // in between: read it again and put these changes on top.
        const { data: after, error: checkError } = await client
          .from("agency_records")
          .select("updated_at")
          .eq("entity", entity)
          .eq("record_id", id)
          .maybeSingle();
        if (checkError) throw checkError;
        if (!after) throw new Error("This was deleted by someone else.");
        if (after.updated_at === row.updated_at) throw new NoPermissionError();
      }
      throw new Error("This record keeps changing. Please try again in a moment.");
    },
    updateMany: async (conditions, patch) => {
      const rows = (await fetchRecords(conditions)).filter((record) => matches(record, conditions));
      return Promise.all(rows.map((record) => entityApi(entity).update(record.id, patch)));
    },
    delete: async (id) => {
      const client = requireSupabase();
      // Ask for the deleted rows: a delete that row-level security refuses removes
      // nothing without returning an error, and must not look like a success.
      const { data, error } = await client
        .from("agency_records")
        .delete()
        .eq("entity", entity)
        .eq("record_id", id)
        .select("record_id");
      if (error) throw error;
      if (!data?.length) {
        throw new Error("Nothing was deleted. You may not have permission, or it was already removed.");
      }
      return {};
    },
    /** @param {{ query?: Record<string, unknown>, groupBy?: string, count?: boolean, sum?: string }} options */
    aggregate: async ({ query = {}, groupBy, count, sum } = {}) => {
      const rows = (await fetchRecords(query)).filter((record) => matches(record, query));
      if (!groupBy) {
        return { rows: [{ count: count ? rows.length : undefined, sum: sum ? rows.reduce((total, row) => total + (Number(row[sum]) || 0), 0) : undefined }] };
      }
      const groups = new Map();
      rows.forEach((record) => {
        const key = record[groupBy] || "";
        const group = groups.get(key) || { [groupBy]: key, count: 0, sum: 0 };
        group.count += 1;
        if (sum) group.sum += Number(record[sum]) || 0;
        groups.set(key, group);
      });
      return { rows: [...groups.values()] };
    },
  };
}

export const db = {
  entities: new Proxy({}, { get: (_target, entity) => entityApi(String(entity)) }),
  functions: {
    invoke: async (name, options = {}) => {
      const client = requireSupabase();
      const functionName = {
        createCheckoutSession: "create-checkout-session",
      }[name] || name;
      const body = options.body ?? options;
      const { data, error } = await client.functions.invoke(functionName, { body });
      if (error) throw error;
      return data;
    },
  },
  integrations: {
    Core: {
      /**
       * Upload a file. `target` says where it belongs:
       *  - { entity, recordId }: a private file of that record (Task, MediaAsset, Client, User, Expense);
       *  - { branding: true }: a public branding image (admins only).
       * file_url is what to store: a private reference, or the branding image's public link.
       */
      UploadFile: async (file, target = {}) => {
        if (target.branding) {
          const url = await uploadBrandingImage(file);
          return { file_url: url, file_name: file.name };
        }
        if (!target.entity) throw new Error("Choose which record the file belongs to.");
        return uploadPrivateFile(file, target);
      },
      /** Older expense receipts: a path in the old bucket. Newer files are signed with signedUrl(). */
      CreateFileSignedUrl: async ({ file_uri }) => {
        const client = requireSupabase();
        const { data, error } = await client.storage.from(FILE_BUCKET).createSignedUrl(file_uri, 3600);
        if (error) throw error;
        return { signed_url: data.signedUrl };
      },
    },
  },
};
