// Public: the quick request link. Deploy with --no-verify-jwt (see config.toml).
// It can only send a request; see _shared/requestLink.ts for every answer it gives.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { BUCKET, MAX_FILE_BYTES, SEND_FAILED, TOO_BIG, handleRequestLink, type Input } from "../_shared/requestLink.ts";

function corsHeaders(origin: string | null) {
  const configuredOrigin = Deno.env.get("APP_SITE_URL")?.replace(/\/$/, "");
  const allowedOrigins = new Set([
    configuredOrigin,
    "http://localhost:4173",
    "http://127.0.0.1:4173",
    "http://localhost:5174",
    "http://127.0.0.1:5174",
  ].filter(Boolean));
  return {
    "Access-Control-Allow-Origin": origin && allowedOrigins.has(origin) ? origin : "null",
    "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
    "Cache-Control": "no-store",
  };
}

function reply(body: unknown, status: number, origin: string | null) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(origin), "Content-Type": "application/json" },
  });
}

Deno.serve(async (request) => {
  const origin = request.headers.get("origin");
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders(origin) });
  if (request.method !== "POST") return reply({ error: "Not found." }, 404, origin);

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceRoleKey) return reply({ error: SEND_FAILED }, 503, origin);

  // A body larger than one file and its fields is refused before it is read.
  const length = Number(request.headers.get("content-length") || 0);
  if (length > MAX_FILE_BYTES + 64 * 1024) return reply({ error: TOO_BIG }, 413, origin);

  let input: Input;
  try {
    if ((request.headers.get("content-type") || "").startsWith("multipart/form-data")) {
      const form = await request.formData();
      const file = form.get("file");
      input = {
        action: String(form.get("action") || ""),
        code: String(form.get("code") || ""),
        session_id: String(form.get("session_id") || ""),
        voice_note: form.get("voice_note") === "true",
        file: file instanceof File
          ? { name: file.name, type: file.type, size: file.size, bytes: new Uint8Array(await file.arrayBuffer()) }
          : null,
      };
    } else {
      const body = await request.json();
      input = {
        action: String(body?.action || ""),
        code: String(body?.code || ""),
        session_id: String(body?.session_id || ""),
        message: typeof body?.message === "string" ? body.message : "",
        needed_by: typeof body?.needed_by === "string" ? body.needed_by : "",
      };
    }
  } catch {
    return reply({ error: SEND_FAILED }, 400, origin);
  }

  const admin = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const storage = admin.storage.from(BUCKET);
  const answer = await handleRequestLink(input, {
    rpc: (name, args) => admin.rpc(name, args),
    upload: (path, bytes, contentType) => storage.upload(path, bytes, { contentType, upsert: false, cacheControl: "3600" }),
    list: (folder) => storage.list(folder, { limit: 100 }),
    remove: (paths) => storage.remove(paths),
    randomId: () => crypto.randomUUID(),
    now: () => Date.now(),
  }).catch(() => ({ status: 503, body: { error: SEND_FAILED } }));
  return reply(answer.body, answer.status, origin);
});
