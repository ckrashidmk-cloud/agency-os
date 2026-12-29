// Stops a Vercel build that would connect to the wrong database. Run by vite.config.js
// on every build. Does nothing outside Vercel (VERCEL_ENV not set), so local builds and
// development work as before. Messages never include the address or any key.
//
//   production (main):              MUST use the live project
//   preview, and any other Vercel   must NOT use the live project, and must have
//   environment (development, a     an address (the test project)
//   custom one):
export const LIVE_PROJECT_REF = "kpxqjpzilsfsyeusubyb";

/** Why this build must stop, or "" when it may go on. Reads only the two names given. */
export function deployEnvProblem({ VERCEL_ENV: vercelEnv, VITE_SUPABASE_URL: url } = {}) {
  const environment = String(vercelEnv || "").trim();
  if (!environment) return ""; // not on Vercel: local build or development

  const address = String(url || "").trim();
  const live = address.toLowerCase().includes(LIVE_PROJECT_REF);

  if (environment === "production") {
    if (!address) return "Production build stopped: VITE_SUPABASE_URL is not set. Production must use the live project.";
    if (!live) return "Production build stopped: VITE_SUPABASE_URL is not the live project. Production must use the live project.";
    return "";
  }

  const name = environment === "preview" ? "Preview" : "Vercel (not production)";
  if (!address) return `${name} build stopped: VITE_SUPABASE_URL is not set. Builds other than production must use the test project.`;
  if (live) return `${name} build stopped: VITE_SUPABASE_URL points at the LIVE project. Builds other than production must use the test project.`;
  return "";
}

/** Throws when the build must stop. */
export function assertDeployEnv(env = process.env) {
  const problem = deployEnvProblem({ VERCEL_ENV: env.VERCEL_ENV, VITE_SUPABASE_URL: env.VITE_SUPABASE_URL });
  if (problem) throw new Error(problem);
}
