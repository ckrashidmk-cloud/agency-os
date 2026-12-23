import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";

const mocks = vi.hoisted(() => ({
  stored: {},
  load: vi.fn(),
  save: vi.fn(),
}));

vi.mock("@/lib/workspaceSettingsService", () => ({
  loadWorkspaceSettings: mocks.load,
  saveWorkspaceSettings: mocks.save,
}));
vi.mock("@/components/branding/LogoUploader", () => ({ default: ({ label }) => <p>{label}</p> }));
vi.mock("@/components/branding/TerminologyEditor", () => ({ default: () => null }));
vi.mock("@/components/branding/CustomFieldsManager", () => ({ default: () => null }));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

import BrandingSettings from "./BrandingSettings";

const STORED = {
  id: "ws-1", workspace_name: "Pumpkin", primary_hex: "#2f6f4e", secondary_hex: "#111111",
  accent_hex: "#222222", text_hex: "#ffffff", sidebar_text_hex: "#eeeeee", theme_mode: "dark",
};

const bar = () => screen.queryByRole("region", { name: "Unsaved changes" });

async function pickPrimary(user, hex) {
  await user.click(await screen.findByRole("tab", { name: "Theme & Colors" }));
  await user.click(screen.getByRole("button", { name: "Pick color for Primary Color" }));
  await user.click(await screen.findByRole("button", { name: `Select colour ${hex}` }));
}

describe("Branding saving", () => {
  beforeEach(() => {
    mocks.load.mockReset();
    mocks.save.mockReset();
    mocks.load.mockResolvedValue({ ...STORED });
    mocks.save.mockImplementation(async (changes) => ({ ...STORED, ...changes }));
  });

  it("shows the bar only after a change and saves only the changed field", async () => {
    const user = userEvent.setup();
    render(<MemoryRouter><BrandingSettings /></MemoryRouter>);
    await screen.findByRole("tab", { name: "Theme & Colors" });
    expect(bar()).not.toBeInTheDocument();
    await pickPrimary(user, "#ef4444");
    await user.click(within(bar()).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
    expect(mocks.save).toHaveBeenCalledWith({ primary_hex: "#ef4444" });
    await waitFor(() => expect(bar()).not.toBeInTheDocument());
  });

  it("does not overwrite a workspace name saved on Settings in the meantime", async () => {
    const user = userEvent.setup();
    render(<MemoryRouter><BrandingSettings /></MemoryRouter>);
    await screen.findByRole("tab", { name: "Theme & Colors" });
    // Someone renames the workspace on the Settings page after Branding loaded.
    mocks.load.mockResolvedValue({ ...STORED, workspace_name: "Pumpkin Media" });
    await pickPrimary(user, "#ef4444");
    await user.click(within(bar()).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
    expect(mocks.save.mock.calls[0][0]).not.toHaveProperty("workspace_name");
  });

  it("refuses when the same field was saved elsewhere, and keeps the edit", async () => {
    const user = userEvent.setup();
    render(<MemoryRouter><BrandingSettings /></MemoryRouter>);
    await screen.findByRole("tab", { name: "Theme & Colors" });
    mocks.load.mockResolvedValue({ ...STORED, primary_hex: "#3b82f6" });
    await pickPrimary(user, "#ef4444");
    await user.click(within(bar()).getByRole("button", { name: "Save" }));
    expect(await within(bar()).findByRole("alert")).toHaveTextContent("Primary colour is now “#3b82f6”");
    expect(mocks.save).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Pick color for Primary Color" })).toHaveTextContent("#ef4444");
  });

  it("a failed save keeps the edit and shows the error", async () => {
    mocks.save.mockRejectedValue(new Error("Network down"));
    const user = userEvent.setup();
    render(<MemoryRouter><BrandingSettings /></MemoryRouter>);
    await pickPrimary(user, "#ef4444");
    await user.click(within(bar()).getByRole("button", { name: "Save" }));
    expect(await within(bar()).findByRole("alert")).toHaveTextContent("Network down");
    expect(screen.getByRole("button", { name: "Pick color for Primary Color" })).toHaveTextContent("#ef4444");
  });
});
