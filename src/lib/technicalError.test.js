import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@/lib/supabaseClient", () => ({ requireSupabase: () => ({ functions: { invoke: mocks.invoke } }) }));

import { emailSettingsService } from "./emailSettingsService";
import { authSettingsService } from "./authSettingsService";

describe("plain service errors", () => {
  beforeEach(() => mocks.invoke.mockReset());

  it("email: a missing server function gives a plain message, with the cause kept apart", async () => {
    mocks.invoke.mockResolvedValue({ data: null, error: Object.assign(new Error("Not found"), { context: { status: 404, clone: () => ({ json: async () => ({}) }) } }) });
    const error = await emailSettingsService.load().catch((caught) => caught);
    expect(error.message).toBe("The email service is not set up on the server yet.");
    expect(error.technical).toMatch(/manage-email-settings Edge Function is not deployed/);
  });

  it("sign-in: a missing server function gives a plain message, with the cause kept apart", async () => {
    mocks.invoke.mockResolvedValue({ data: null, error: Object.assign(new Error("Not found"), { context: { status: 404, clone: () => ({ json: async () => ({ code: "NOT_FOUND" }) }) } }) });
    const error = await authSettingsService.getAdmin().catch((caught) => caught);
    expect(error.message).toBe("The sign-in settings service is not set up on the server yet.");
    expect(error.technical).toMatch(/supabase functions deploy manage-auth-settings/);
  });

  it("keeps the server's own plain messages as they are", async () => {
    mocks.invoke.mockResolvedValue({ data: null, error: Object.assign(new Error("x"), { context: { status: 400, clone: () => ({ json: async () => ({ error: "Enter a valid sender email address." }) }) } }) });
    const error = await emailSettingsService.save({}).catch((caught) => caught);
    expect(error.message).toBe("Enter a valid sender email address.");
  });
});
