// The Vercel build check: previews never use the live database, production always does,
// and nothing changes outside Vercel. Messages never contain the address.
import { describe, it, expect } from "vitest";
import { LIVE_PROJECT_REF, assertDeployEnv, deployEnvProblem } from "../../scripts/checkDeployEnv.mjs";

const LIVE = `https://${LIVE_PROJECT_REF}.supabase.co`;
const TEST = "https://abcdefghijklmnopqrst.supabase.co";

describe("Vercel preview builds", () => {
  it("fail when the address is the live project", () => {
    expect(deployEnvProblem({ VERCEL_ENV: "preview", VITE_SUPABASE_URL: LIVE })).toMatch(/^Preview build stopped: .*LIVE project/);
    expect(deployEnvProblem({ VERCEL_ENV: "preview", VITE_SUPABASE_URL: LIVE.toUpperCase() })).toMatch(/LIVE project/);
    expect(deployEnvProblem({ VERCEL_ENV: "preview", VITE_SUPABASE_URL: ` ${LIVE.toUpperCase()}/ ` })).toMatch(/LIVE project/);
  });
  it("fail when the address is missing or blank", () => {
    expect(deployEnvProblem({ VERCEL_ENV: "preview" })).toMatch(/^Preview build stopped: VITE_SUPABASE_URL is not set/);
    expect(deployEnvProblem({ VERCEL_ENV: "preview", VITE_SUPABASE_URL: "   " })).toMatch(/not set/);
  });
  it("go on with the test project", () => {
    expect(deployEnvProblem({ VERCEL_ENV: "preview", VITE_SUPABASE_URL: TEST })).toBe("");
  });
});

describe("Vercel production builds", () => {
  it("fail when the address is not the live project", () => {
    expect(deployEnvProblem({ VERCEL_ENV: "production", VITE_SUPABASE_URL: TEST })).toMatch(/^Production build stopped: .*not the live project/);
  });
  it("fail when the address is missing", () => {
    expect(deployEnvProblem({ VERCEL_ENV: "production", VITE_SUPABASE_URL: "" })).toMatch(/^Production build stopped: .*not set/);
  });
  it("go on with the live project", () => {
    expect(deployEnvProblem({ VERCEL_ENV: "production", VITE_SUPABASE_URL: LIVE })).toBe("");
  });
});

describe("other Vercel environments (development, custom)", () => {
  it("fail with the live address, in any capitals", () => {
    for (const env of ["development", "staging", "qa"]) {
      expect(deployEnvProblem({ VERCEL_ENV: env, VITE_SUPABASE_URL: LIVE })).toMatch(/^Vercel \(not production\) build stopped: .*LIVE project/);
      expect(deployEnvProblem({ VERCEL_ENV: env, VITE_SUPABASE_URL: LIVE.toUpperCase() })).toMatch(/LIVE project/);
    }
  });
  it("fail with no address, and go on with the test project", () => {
    expect(deployEnvProblem({ VERCEL_ENV: "development" })).toMatch(/not set/);
    expect(deployEnvProblem({ VERCEL_ENV: "development", VITE_SUPABASE_URL: TEST })).toBe("");
  });
});

describe("outside Vercel", () => {
  it("local builds and development are never stopped, whatever the address", () => {
    for (const url of [LIVE, TEST, "", undefined]) {
      expect(deployEnvProblem({ VITE_SUPABASE_URL: url })).toBe("");
      expect(deployEnvProblem({ VERCEL_ENV: "", VITE_SUPABASE_URL: url })).toBe("");
    }
  });
});

describe("messages", () => {
  it("never contain the address or any part of it", () => {
    const secretLooking = "https://zzzzsecretrefzzzzzzz.supabase.co";
    const cases = [
      { VERCEL_ENV: "preview", VITE_SUPABASE_URL: LIVE },
      { VERCEL_ENV: "preview", VITE_SUPABASE_URL: "" },
      { VERCEL_ENV: "production", VITE_SUPABASE_URL: secretLooking },
    ];
    for (const env of cases) {
      const message = deployEnvProblem(env);
      expect(message).not.toBe("");
      expect(message).not.toContain("supabase.co");
      expect(message).not.toContain(LIVE_PROJECT_REF);
      expect(message).not.toContain("zzzzsecretref");
    }
  });
  it("assertDeployEnv throws the message, and reads only VERCEL_ENV and VITE_SUPABASE_URL", () => {
    expect(() => assertDeployEnv({ VERCEL_ENV: "preview", VITE_SUPABASE_URL: LIVE, VITE_SUPABASE_ANON_KEY: "a-key" })).toThrow(/^Preview build stopped/);
    expect(() => assertDeployEnv({ VERCEL_ENV: "preview", VITE_SUPABASE_URL: TEST })).not.toThrow();
  });
});
