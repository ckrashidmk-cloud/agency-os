import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

const mocks = vi.hoisted(() => ({ load: vi.fn(), loadActivity: vi.fn() }));
vi.mock("@/lib/emailSettingsService", () => ({
  emailSettingsService: { load: mocks.load, loadActivity: mocks.loadActivity, save: vi.fn(), checkDomain: vi.fn(), sendTest: vi.fn() },
}));
vi.mock("@/lib/supabaseClient", () => ({ isDevelopmentAuthBypass: false }));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

import EmailSettingsPanel from "./EmailSettingsPanel";

describe("email settings status", () => {
  beforeEach(() => {
    mocks.load.mockReset();
    mocks.loadActivity.mockReset();
    mocks.loadActivity.mockResolvedValue({ activity: [], total: 0 });
  });

  const renderPanel = () => render(<MemoryRouter><EmailSettingsPanel section="sender" /></MemoryRouter>);

  it("shows Checking… until the server answers, never Not configured", async () => {
    mocks.load.mockReturnValue(new Promise(() => {}));
    renderPanel();
    expect(await screen.findByText("API key: Checking…")).toBeInTheDocument();
    expect(screen.getByText("API key OK: Checking…")).toBeInTheDocument();
    expect(screen.queryByText(/Not configured|Missing or not verified/)).not.toBeInTheDocument();
  });

  it("says it could not check when the check fails", async () => {
    mocks.load.mockRejectedValue(new Error("offline"));
    renderPanel();
    expect(await screen.findByText("API key: Could not check")).toBeInTheDocument();
    expect(screen.getByText("Domain verified: Could not check")).toBeInTheDocument();
    expect(screen.queryByText(/Not configured|Missing or not verified/)).not.toBeInTheDocument();
  });

  it("shows the real result once it arrives", async () => {
    mocks.load.mockResolvedValue({
      settings: { sender_email: "hello@agency.example" },
      status: { apiKeyStatus: "verified", apiKeyConfigured: true, senderDomainVerified: false, senderEmailSaved: true, applicationUrlPublicHttps: true },
    });
    renderPanel();
    expect(await screen.findByText(/API key: OK/)).toBeInTheDocument();
    expect(screen.getByText("Domain verified: Missing or not verified")).toBeInTheDocument();
    // The stored sender shows in the form, and loading is not counted as a change.
    expect(screen.getByLabelText("Sender email address")).toHaveValue("hello@agency.example");
    expect(screen.queryByRole("region", { name: "Unsaved changes" })).not.toBeInTheDocument();
  });
});
