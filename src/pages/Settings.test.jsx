import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";

const mocks = vi.hoisted(() => ({
  user: { id: "admin-1", role: "admin" },
  settings: {},
  saveSettings: vi.fn(),
  toast: vi.fn(),
  // Records the currency-change check reads.
  records: { Invoice: [], Income: [], Project: [] },
}));

vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ user: mocks.user }) }));
vi.mock("@/lib/WorkspaceSettingsContext", async (importOriginal) => ({
  ...(await importOriginal()),
  useWorkspaceSettings: () => ({
    settings: mocks.settings, loading: false, error: "", saveSettings: mocks.saveSettings, reloadSettings: vi.fn(),
  }),
}));
vi.mock("@/lib/dataClient", () => ({ db: { entities: {
  Workflow: { list: async () => [] },
  WorkflowStage: { list: async () => [] },
  Invoice: { list: async () => mocks.records.Invoice },
  Income: { list: async () => mocks.records.Income },
  Project: { list: async () => mocks.records.Project },
} } }));
vi.mock("@/lib/authSettingsService", () => ({ authSettingsService: { getAdmin: async () => ({ settings: {}, providers: {} }) } }));
vi.mock("@/lib/legacyDataMigration", () => ({ migrateLegacyBrowserRecords: vi.fn() }));
vi.mock("@/lib/supabaseClient", () => ({ isDevelopmentAuthBypass: false, isSupabaseConfigured: true }));
vi.mock("@/components/settings/UserSettingsPanel", () => ({ default: ({ section }) => <p>Account panel: {section}</p> }));
vi.mock("@/components/settings/EmailSettingsPanel", () => ({ default: ({ section }) => <p>Email panel: {section}</p> }));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: mocks.toast }) }));

import Settings from "./Settings";

const SETTINGS = {
  workspace_name: "Pumpkin", agency_email: "", agency_phone: "", default_language: "en-US",
  date_format: "dd MMM yyyy", timezone: "Asia/Kolkata", default_currency: "INR",
  default_landing_page: "/", portal_hide_assignee_names: false, enabled_modules: {},
};

function renderSettings(path = "/settings/region") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/settings" element={<Settings />} />
        <Route path="/settings/:section" element={<Settings />} />
      </Routes>
    </MemoryRouter>,
  );
}

async function choose(user, comboName, optionName) {
  await user.click(screen.getByRole("combobox", { name: comboName }));
  await user.click(await screen.findByRole("option", { name: optionName }));
}

describe("Settings sections", () => {
  beforeEach(() => {
    mocks.user = { id: "admin-1", role: "admin" };
    mocks.settings = { ...SETTINGS };
  });

  it("opens Business details for admins at /settings, with the grouped side list", async () => {
    renderSettings("/settings");
    expect(await screen.findByRole("heading", { name: "Business details", level: 2 })).toBeInTheDocument();
    const nav = screen.getByRole("navigation", { name: "Settings sections" });
    for (const group of ["My account", "Agency", "App", "Access", "Email", "Advanced"]) {
      expect(within(nav).getByRole("group", { name: group })).toBeInTheDocument();
    }
    expect(within(nav).getByRole("link", { name: "Business details" })).toHaveAttribute("aria-current", "page");
    expect(within(nav).getByRole("link", { name: "Templates" })).toHaveAttribute("href", "/settings/email-templates");
    expect(screen.getByRole("combobox", { name: "Settings section" })).toBeInTheDocument();
  });

  it("each section has its own address, so a refresh keeps the place", async () => {
    renderSettings("/settings/email-activity");
    expect(await screen.findByText("Email panel: activity")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Activity" })).toHaveAttribute("aria-current", "page");
  });

  it("old tab names still open the right section", async () => {
    renderSettings("/settings/general");
    expect(await screen.findByRole("link", { name: "Business details" })).toHaveAttribute("aria-current", "page");
  });

  it("the phone dropdown moves between sections", async () => {
    const user = userEvent.setup();
    renderSettings("/settings/business");
    await choose(user, "Settings section", "Security");
    expect(await screen.findByText("Account panel: security")).toBeInTheDocument();
  });

  it("staff see only My account, and admin sections send them to Profile", async () => {
    mocks.user = { id: "staff-1", role: "staff" };
    renderSettings("/settings/business");
    expect(await screen.findByText("Account panel: profile")).toBeInTheDocument();
    const nav = screen.getByRole("navigation", { name: "Settings sections" });
    expect(within(nav).getByRole("group", { name: "My account" })).toBeInTheDocument();
    expect(within(nav).queryByRole("group", { name: "Agency" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Workspace name")).not.toBeInTheDocument();
  });
});

describe("Settings > General currency", () => {
  beforeEach(() => {
    mocks.user = { id: "admin-1", role: "admin" };
    mocks.settings = { ...SETTINGS };
    mocks.saveSettings.mockReset();
    mocks.saveSettings.mockResolvedValue({});
    mocks.toast.mockReset();
    mocks.records = { Invoice: [], Income: [], Project: [] };
  });

  it("lists each currency as symbol, code and name", async () => {
    const user = userEvent.setup();
    renderSettings();
    expect(screen.getByRole("combobox", { name: "Default currency" })).toHaveTextContent("₹ INR - Indian Rupee");
    await user.click(screen.getByRole("combobox", { name: "Default currency" }));
    const list = await screen.findByRole("listbox");
    expect(within(list).getByRole("option", { name: "$ USD - US Dollar" })).toBeInTheDocument();
    expect(within(list).getByRole("option", { name: "AED - United Arab Emirates Dirham" })).toBeInTheDocument();
  });

  it("shows currency as the symbol by default, with a live preview of 100000", async () => {
    const user = userEvent.setup();
    renderSettings();
    expect(screen.getByRole("combobox", { name: "Show currency as" })).toHaveTextContent("Symbol (₹)");
    expect(screen.getByTestId("currency-preview")).toHaveTextContent("₹100,000.00");
    await choose(user, "Show currency as", "Code (INR)");
    expect(screen.getByTestId("currency-preview").textContent).toMatch(/^INR\s100,000\.00$/);
    await choose(user, "Default currency", "€ EUR - Euro");
    expect(screen.getByTestId("currency-preview").textContent).toMatch(/^EUR\s100,000\.00$/);
  });

  it("saves the display choice without asking when the currency is unchanged", async () => {
    const user = userEvent.setup();
    renderSettings();
    await choose(user, "Show currency as", "Code (INR)");
    await user.click(screen.getByRole("button", { name: "Save settings" }));
    await waitFor(() => expect(mocks.saveSettings).toHaveBeenCalled());
    expect(mocks.saveSettings.mock.calls[0][0]).toMatchObject({ default_currency: "INR", currency_display: "code" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("asks before saving a changed currency and does not save on Cancel", async () => {
    const user = userEvent.setup();
    renderSettings();
    await choose(user, "Default currency", "AED - United Arab Emirates Dirham");
    await user.click(screen.getByRole("button", { name: "Save settings" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("This changes the symbol only. Existing amounts are not converted.");
    expect(dialog).toHaveTextContent("₹100,000.00 will show as AED");
    expect(mocks.saveSettings).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(mocks.saveSettings).not.toHaveBeenCalled();
  });

  it("saves the new currency once confirmed", async () => {
    const user = userEvent.setup();
    renderSettings();
    await choose(user, "Default currency", "$ USD - US Dollar");
    await user.click(screen.getByRole("button", { name: "Save settings" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Change currency and save" }));
    await waitFor(() => expect(mocks.saveSettings).toHaveBeenCalledTimes(1));
    expect(mocks.saveSettings.mock.calls[0][0]).toMatchObject({ default_currency: "USD", currency_display: "symbol" });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("warns that stored base amounts are not converted", async () => {
    const user = userEvent.setup();
    renderSettings();
    await choose(user, "Default currency", "$ USD - US Dollar");
    await user.click(screen.getByRole("button", { name: "Save settings" }));
    expect(await screen.findByRole("dialog")).toHaveTextContent("Stored exchange rates and base amounts are not converted either.");
  });

  it("blocks the change while records store base amounts in the current currency", async () => {
    mocks.records = {
      Invoice: [
        { id: "i1", invoice_number: "INV-7", currency: "AED", total_amount: 1000, exchange_rate: 22.7, base_amount: 22700, base_currency: "INR" },
        // No rate yet, and older records with no currency: these do not block.
        { id: "i2", invoice_number: "INV-8", currency: "AED", total_amount: 500 },
        { id: "i3", invoice_number: "INV-1", total_amount: 900 },
      ],
      Income: [],
      Project: [{ id: "p1", name: "Dubai launch", currency: "AED", budget: 5000, base_amount: 113500, base_currency: "INR" }],
    };
    const user = userEvent.setup();
    renderSettings();
    await choose(user, "Default currency", "$ USD - US Dollar");
    await user.click(screen.getByRole("button", { name: "Save settings" }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalled());
    const message = mocks.toast.mock.calls[0][0];
    expect(message.title).toBe("The default currency cannot change yet");
    expect(message.description).toContain("1 invoice (INV-7), 1 project (Dubai launch)");
    expect(message.description).not.toContain("INV-8");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(mocks.saveSettings).not.toHaveBeenCalled();
  });
});
