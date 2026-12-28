import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";

const mocks = vi.hoisted(() => ({
  stored: {},
  settings: {},
  saveSettings: vi.fn(async (changes) => changes),
  load: vi.fn(),
  save: vi.fn(),
}));

vi.mock("@/lib/workspaceSettingsService", () => ({
  loadWorkspaceSettings: mocks.load,
  saveWorkspaceSettings: mocks.save,
}));
vi.mock("@/components/branding/LogoUploader", () => ({ default: ({ label, hint, children }) => <div><p>{label}</p><p>{hint}</p>{children}</div> }));
vi.mock("@/components/branding/TerminologyEditor", () => ({ default: () => null }));
vi.mock("@/components/branding/CustomFieldsManager", () => ({ default: () => null }));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ user: { id: "admin-1", role: "admin" } }) }));
// Custom presets are a shared list in the workspace settings.
vi.mock("@/lib/WorkspaceSettingsContext", () => ({ useWorkspaceSettings: () => ({ settings: mocks.settings, saveSettings: mocks.saveSettings }) }));

import BrandingSettings from "./BrandingSettings";

const STORED = {
  id: "ws-1", workspace_name: "Pumpkin", primary_hex: "#2f6f4e", secondary_hex: "#111111",
  accent_hex: "#222222", text_hex: "#ffffff", sidebar_text_hex: "#eeeeee", theme_mode: "dark",
};

// A large page: its first render is slow when the whole suite runs at once.
vi.setConfig({ testTimeout: 45000 });
const SLOW = { timeout: 10000 };

const bar = () => screen.queryByRole("region", { name: "Unsaved changes" });

async function pickPrimary(user, hex) {
  await user.click(await screen.findByRole("tab", { name: "Theme & Colors" }, SLOW));
  await user.click(screen.getByRole("button", { name: "Pick color for Primary Color" }));
  await user.click(await screen.findByRole("button", { name: `Select colour ${hex}` }, SLOW));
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
    await screen.findByRole("tab", { name: "Theme & Colors" }, SLOW);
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
    await screen.findByRole("tab", { name: "Theme & Colors" }, SLOW);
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
    await screen.findByRole("tab", { name: "Theme & Colors" }, SLOW);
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

describe("Branding identity", () => {
  beforeEach(() => {
    mocks.load.mockReset();
    mocks.load.mockResolvedValue({ ...STORED, favicon_url: "https://cdn.example/favicon.png" });
  });

  it("shows the workspace name with a link to Business details, not a second field", async () => {
    render(<MemoryRouter><BrandingSettings /></MemoryRouter>);
    expect(await screen.findByTestId("branding-workspace-name")).toHaveTextContent("Pumpkin");
    expect(screen.getByRole("link", { name: "Change it in Business details" })).toHaveAttribute("href", "/settings/business");
    expect(screen.queryByRole("textbox", { name: /workspace name/i })).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText("Your Agency Name")).not.toBeInTheDocument();
  });

  it("gives each image its best size and file type", async () => {
    render(<MemoryRouter><BrandingSettings /></MemoryRouter>);
    expect(await screen.findByText(/PNG or SVG with a transparent background, at least 400 × 120 px/)).toBeInTheDocument();
    expect(screen.getByText(/square PNG or ICO, 512 × 512 px/)).toBeInTheDocument();
    expect(screen.getByText(/at least 128 × 128 px/)).toBeInTheDocument();
    expect(screen.getByText(/1920 × 1080 px/)).toBeInTheDocument();
  });

  it("previews the favicon at 16 and 32 px in a browser tab", async () => {
    render(<MemoryRouter><BrandingSettings /></MemoryRouter>);
    const preview = await screen.findByRole("group", { name: "Favicon preview" });
    const small = within(preview).getByAltText("Favicon at 16 px");
    expect(small).toHaveAttribute("width", "16");
    expect(small).toHaveAttribute("src", "https://cdn.example/favicon.png");
    expect(within(preview).getByAltText("Favicon at 32 px")).toHaveAttribute("width", "32");
    expect(within(preview).getByText("Pumpkin")).toBeInTheDocument();
  });
});

describe("Branding theme", () => {
  beforeEach(() => {
    mocks.load.mockReset();
    mocks.load.mockResolvedValue({ ...STORED, primary_hex: "#2fd16b", accent_hex: "#2a2a2a", sidebar_text_hex: "#e5e5e5" });
  });

  async function openTheme(user) {
    render(<MemoryRouter><BrandingSettings /></MemoryRouter>);
    await user.click(await screen.findByRole("tab", { name: "Theme & Colors" }, SLOW));
  }

  it("previews the sidebar, a button, a card and a label", async () => {
    const user = userEvent.setup();
    await openTheme(user);
    const preview = screen.getByRole("group", { name: "Theme preview" });
    expect(within(preview).getByText("Dashboard")).toHaveClass("bg-sidebar-accent");
    expect(within(preview).getByText("Button")).toHaveClass("bg-primary", "text-primary-foreground");
    expect(within(preview).getByText("Card title").closest(".bg-card")).not.toBeNull();
    expect(within(preview).getByText("Label")).toHaveClass("bg-accent");
    expect(screen.getByText("All text in these colours is easy to read.")).toBeInTheDocument();
  });

  it("warns when text will be hard to read", async () => {
    const user = userEvent.setup();
    await openTheme(user);
    await user.click(screen.getByRole("button", { name: "Pick color for Accent Color" }));
    await user.click(await screen.findByRole("button", { name: "Select colour #ffffff" }));
    expect(await screen.findByText("Some text will be hard to read")).toBeInTheDocument();
    expect(screen.getByText(/Text on labels: contrast 1:1, needs at least 4.5:1/)).toBeInTheDocument();
  });

  it("Reset to last saved puts the saved theme back", async () => {
    const user = userEvent.setup();
    await openTheme(user);
    const reset = screen.getByRole("button", { name: "Reset to last saved" });
    expect(reset).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Pick color for Primary Color" }));
    await user.click(await screen.findByRole("button", { name: "Select colour #ef4444" }));
    await user.keyboard("{Escape}");
    expect(reset).toBeEnabled();
    expect(bar()).toBeInTheDocument();
    await user.click(reset);
    expect(screen.getByRole("button", { name: "Pick color for Primary Color" })).toHaveTextContent("#2fd16b");
    expect(bar()).not.toBeInTheDocument();
  });

  it("says custom presets are shared with every admin, and saves them in the workspace settings", async () => {
    const user = userEvent.setup();
    await openTheme(user);
    expect(screen.getByText(/Custom presets are shared with every admin, on every device/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Save Current Colors as Preset/ }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("Shared with every admin, on every device.");
    await user.type(within(dialog).getByRole("textbox"), "Festive");
    await user.click(within(dialog).getByRole("button", { name: /Save/ }));
    await waitFor(() => expect(mocks.saveSettings).toHaveBeenCalledWith({ custom_theme_presets: [expect.objectContaining({ label: "Festive", mode: "dark" })] }));
  });

  it("offers to import presets saved only in this browser", async () => {
    localStorage.setItem("__agency_os_custom_presets__", JSON.stringify([{ id: "custom_9", label: "Old browser preset", primary: "#e8590c" }]));
    render(<MemoryRouter><BrandingSettings /></MemoryRouter>);
    const offer = await screen.findByRole("button", { name: "Import 1 item saved in this browser" });
    await userEvent.click(offer);
    await waitFor(() => expect(mocks.saveSettings).toHaveBeenCalledWith({ custom_theme_presets: [expect.objectContaining({ label: "Old browser preset" })] }));
    expect(localStorage.getItem("__agency_os_custom_presets__")).toBeNull();
    localStorage.clear();
  });
});

describe("Branding on phones", () => {
  beforeEach(() => {
    mocks.load.mockReset();
    mocks.load.mockResolvedValue({ ...STORED });
    mocks.settings = { custom_theme_presets: [{ id: "custom_1", label: "My brand", primary: "#e8590c", secondary: "#111111", accent: "#2a2a2a", text: "#f5f5f5", sidebar_text: "#e5e5e5", mode: "dark" }] };
  });

  it("custom preset delete buttons are reachable by touch and keyboard, with a 44px tap area", async () => {
    const user = userEvent.setup();
    render(<MemoryRouter><BrandingSettings /></MemoryRouter>);
    await user.click(await screen.findByRole("tab", { name: "Theme & Colors" }, SLOW));
    const remove = screen.getByRole("button", { name: "Delete preset My brand" });
    expect(remove).toHaveClass("max-md:flex", "focus-visible:flex", "max-md:after:-inset-3");
  });

  it("theme mode buttons are 44px tall on phones", async () => {
    const user = userEvent.setup();
    render(<MemoryRouter><BrandingSettings /></MemoryRouter>);
    await user.click(await screen.findByRole("tab", { name: "Theme & Colors" }, SLOW));
    expect(screen.getByRole("button", { name: /Dark Mode/ })).toHaveClass("max-md:min-h-11");
    expect(screen.getByRole("button", { name: /Light Mode/ })).toHaveClass("max-md:min-h-11");
  });
});
