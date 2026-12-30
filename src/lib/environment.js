// Which Supabase project the app is connected to. Everything that is not the live
// project counts as a test copy: the TEST bar shows, and help text names that project.
// Built to fail safe: the bar can be hidden only on the live project.
// One copy of the live project ID, shared with the Vercel build check.
import { LIVE_PROJECT_REF } from "../../scripts/checkDeployEnv.mjs";

export { LIVE_PROJECT_REF };

/** The project ref in a Supabase address ("https://<ref>.supabase.co"), or "". */
export function projectRef(url = import.meta.env.VITE_SUPABASE_URL) {
  const match = /^https:\/\/([a-z0-9]{20})\.supabase\.co\/?$/i.exec(String(url || "").trim());
  return match ? match[1].toLowerCase() : "";
}

/** True only when the app is connected to the live project. */
export function isLiveProject(url = import.meta.env.VITE_SUPABASE_URL) {
  return projectRef(url) === LIVE_PROJECT_REF;
}
