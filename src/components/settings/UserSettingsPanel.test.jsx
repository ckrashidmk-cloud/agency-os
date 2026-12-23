import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

const mocks = vi.hoisted(() => ({ getAccount: vi.fn(), user: { id: "staff-1", role: "staff", email: "sam@agency.example" } }));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ user: mocks.user, checkUserAuth: vi.fn(), logout: vi.fn() }) }));
vi.mock("@/lib/userSettingsService", () => ({ userSettingsService: { getAccount: mocks.getAccount } }));
vi.mock("@/lib/supabaseClient", () => ({ isDevelopmentAuthBypass: false }));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

import UserSettingsPanel from "./UserSettingsPanel";
import { technicalError } from "@/lib/technicalError";

const ACCOUNT = {
  account: { display_name: "Sam", username: "sam" },
  authUser: { email: "sam@agency.example", email_confirmed_at: "2026-01-01", identities: [{ provider: "email" }] },
  audit: [],
};

function visibleText(container) {
  const copy = container.cloneNode(true);
  copy.querySelectorAll("details").forEach((panel) => panel.remove());
  return copy.textContent;
}

describe("account settings wording", () => {
  beforeEach(() => {
    mocks.getAccount.mockReset();
    mocks.user = { id: "staff-1", role: "staff", email: "sam@agency.example" };
  });

  for (const section of ["profile", "security"]) {
    it(`${section} does not name Supabase`, async () => {
      mocks.getAccount.mockResolvedValue(ACCOUNT);
      const { container } = render(<MemoryRouter><UserSettingsPanel section={section} /></MemoryRouter>);
      await screen.findByText(section === "profile" ? "Account profile" : "Change password");
      expect(container.textContent).not.toMatch(/supabase/i);
    });
  }

  it("shows staff a plain error and no technical details", async () => {
    mocks.getAccount.mockRejectedValue(technicalError("Could not load your account profile. Try again.", "permission denied for table user_account_profiles"));
    const { container } = render(<MemoryRouter><UserSettingsPanel section="profile" /></MemoryRouter>);
    expect(await screen.findByText("Could not load your account profile. Try again.")).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/permission denied|Technical details/);
  });

  it("gives admins the technical cause in a closed panel", async () => {
    mocks.user = { id: "admin-1", role: "admin", email: "a@agency.example" };
    mocks.getAccount.mockRejectedValue(technicalError("Could not load your account profile. Try again.", "permission denied for table user_account_profiles"));
    const { container } = render(<MemoryRouter><UserSettingsPanel section="profile" /></MemoryRouter>);
    await screen.findByText("Could not load your account profile. Try again.");
    expect(visibleText(container)).not.toMatch(/permission denied/);
    expect(container.querySelector("details").textContent).toMatch(/permission denied/);
  });
});
