// After a new deployment, a tab still running the old version asks for page
// files that no longer exist. Reload once to get the new version; if that does
// not help (or the reload is held up), tell the person instead of leaving them
// on "Loading…".

const RELOAD_KEY = "__agency_os_chunk_reload__";
// A second failure this soon after a reload means reloading again will not help.
const RELOAD_WINDOW_MS = 60_000;
export const NEW_VERSION_EVENT = "agency-os:new-version";

let announced = false;

const STALE_PATTERNS = [
  /failed to fetch dynamically imported module/i,
  /error loading dynamically imported module/i,
  /importing a module script failed/i,
  /unable to preload css/i,
  /loading (css )?chunk .* failed/i,
  /not a valid javascript mime type/i,
  /expected a javascript(-or-wasm)? module script/i,
];

/** True for the errors a missing page file gives. */
export function isStaleBuildError(error) {
  if (!error) return false;
  if (error.name === "ChunkLoadError") return true;
  const message = String(error.message || error);
  return STALE_PATTERNS.some((pattern) => pattern.test(message));
}

const readReload = () => {
  try { return Number(window.sessionStorage.getItem(RELOAD_KEY)) || 0; } catch { return 0; }
};

/**
 * Reload the page, unless it was already reloaded for this a moment ago.
 * @returns {boolean} true when a reload was started.
 */
export function reloadOnce(now = Date.now()) {
  if (now - readReload() < RELOAD_WINDOW_MS) return false;
  try { window.sessionStorage.setItem(RELOAD_KEY, String(now)); } catch { return false; }
  window.location.reload();
  return true;
}

/** A page file loaded: a later failure may reload again. */
export function clearReloadFlag() {
  try { window.sessionStorage.removeItem(RELOAD_KEY); } catch { /* private mode */ }
}

/** Show "New version available: Refresh". */
export function announceNewVersion() {
  announced = true;
  window.dispatchEvent(new CustomEvent(NEW_VERSION_EVENT));
}

export const newVersionAnnounced = () => announced;

/** For catch blocks around other file loads (PDFs): true when the error means a new version. */
export function noticeStaleBuild(error) {
  if (!isStaleBuildError(error)) return false;
  announceNewVersion();
  return true;
}

/** Test helper. */
export function resetStaleBuildState() {
  announced = false;
  clearReloadFlag();
}
