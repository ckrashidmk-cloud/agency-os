// The backup's link to Supabase: the database functions (each checks that the caller is
// an active admin), the last backup, and the stored files. The format is in backup.js.
import { requireSupabase } from "@/lib/supabaseClient";
import { projectRef } from "@/lib/environment";
import { makeFilesBackup, makeRecordsBackup } from "@/lib/backup";

/** supabase.rpc that throws on an error, with the database's message. */
export function supabaseRpc(client = requireSupabase()) {
  return async (name, args = {}) => {
    const { data, error } = await client.rpc(name, args);
    if (error) throw Object.assign(new Error(error.message || `${name} failed.`), { code: error.code });
    return data;
  };
}

/** The last complete backup of each kind: { records: run | null, files: run | null }. */
export async function loadLastBackups(client = requireSupabase()) {
  const last = async (kind) => {
    const { data, error } = await client.from("backup_runs").select("id,kind,finished_at,started_by_email,summary")
      .eq("kind", kind).eq("status", "complete").order("finished_at", { ascending: false }).limit(1);
    if (error) throw error;
    return data?.[0] || null;
  };
  const [records, files] = await Promise.all([last("records"), last("files")]);
  return { records, files };
}

export function saveBytes(bytes, fileName, type = "application/zip") {
  const url = URL.createObjectURL(new Blob([bytes], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60000);
}

const source = () => ({ project_ref: projectRef(), app_url: typeof window === "undefined" ? "" : window.location.origin });

export function downloadRecordsBackup({ user, workspaceName, onProgress, client = requireSupabase() }) {
  return makeRecordsBackup({
    rpc: supabaseRpc(client),
    createdBy: { id: user.id, email: user.email || "" },
    workspaceName,
    source: source(),
    onProgress,
  }).then((built) => {
    saveBytes(built.bytes, built.fileName);
    return built;
  });
}

export function downloadFilesBackup({ user, onProgress, client = requireSupabase() }) {
  return makeFilesBackup({
    rpc: supabaseRpc(client),
    createdBy: { id: user.id, email: user.email || "" },
    download: async (bucket, name) => {
      const { data, error } = await client.storage.from(bucket).download(name);
      if (error) throw error;
      return new Uint8Array(await data.arrayBuffer());
    },
    savePart: async ({ bytes, fileName }) => saveBytes(bytes, fileName),
    onProgress,
  });
}
