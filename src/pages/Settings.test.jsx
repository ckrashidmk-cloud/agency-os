import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";

const mocks = vi.hoisted(() => ({
  user: { id: "admin-1", role: "admin" },
  settings: {},
  saveSettings: vi.fn(),
  reloadSettings: vi.fn(),
  auth: { getAdmin: vi.fn(), update: vi.fn() },
  email: { load: vi.fn() },
  bank: { load: vi.fn(), save: vi.fn() },
  toast: vi.fn(),
  // Records the currency-change check reads.
  records: { Invoice: [], Income: [], Project: [] },
}));

vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ user: mocks.user }) }));
vi.mock("@/lib/WorkspaceSettingsContext", async (importOriginal) => ({
  ...(await importOriginal()),
  useWorkspaceSettings: () => ({
    settings: mocks.settings, loading: false, error: "", saveSettings: mocks.saveSettings, reloadSettings: mocks.reloadSettings,
  }),
}));
vi.mock("@/lib/dataClient", () => ({ db: { entities: {
  Workflow: { list: async () => [] },
  WorkflowStage: { list: async () => [] },
  Invoice: { list: async () => mocks.records.Invoice },
  Income: { list: async () => mocks.records.Income },
  Project: { list: async () => mocks.records.Project },
} } }));
vi.mock("@/lib/authSettingsService", () => ({ authSettingsService: mocks.auth }));
vi.mock("@/lib/emailSettingsService", () => ({ emailSettingsService: mocks.email }));
vi.mock("@/lib/privateSettingsService", async (importOriginal) => ({ ...(await importOriginal()), privateSettingsService: mocks.bank }));
vi.mock("@/lib/legacyDataMigration", () => ({ migrateLegacyBrowserRecords: vi.fn() }));
vi.mock("@/lib/supabaseClient", () => ({ isDevelopmentAuthBypass: false, isSupabaseConfigured: true }));
vi.mock("@/components/settings/UserSettingsPanel", () => ({ default: ({ section }) => <p>Account panel: {section}</p> }));
vi.mock("@/components/settings/EmailSettingsPanel", () => ({ default: ({ section }) => <p>Email panel: {section}</p> }));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: mocks.toast }) }));

import Settings from "./Settings";
import { EMPTY_BANK_FORM as EMPTY_BANK } from "@/lib/bankDetails";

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

beforeEach(() => {
  mocks.auth.getAdmin.mockReset();
  mocks.auth.getAdmin.mockResolvedValue({ settings: {}, providers: {} });
  mocks.auth.update.mockReset();
  mocks.reloadSettings.mockReset();
  mocks.email.load.mockReset();
  mocks.email.load.mockResolvedValue({ status: { configurationVerified: true } });
  mocks.bank.load.mockReset();
  mocks.bank.load.mockResolvedValue({ available: true, bank: { ...EMPTY_BANK } });
  mocks.bank.save.mockReset();
  mocks.bank.save.mockImplementation(async (bank) => bank);
});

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
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(mocks.saveSettings).toHaveBeenCalled());
    // Only the changed field is sent.
    expect(mocks.saveSettings.mock.calls[0][0]).toEqual({ currency_display: "code" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("asks before saving a changed currency and does not save on Cancel", async () => {
    const user = userEvent.setup();
    renderSettings();
    await choose(user, "Default currency", "AED - United Arab Emirates Dirham");
    await user.click(screen.getByRole("button", { name: "Save" }));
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
    await user.click(screen.getByRole("button", { name: "Save" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Change currency and save" }));
    await waitFor(() => expect(mocks.saveSettings).toHaveBeenCalledTimes(1));
    expect(mocks.saveSettings.mock.calls[0][0]).toEqual({ default_currency: "USD" });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("warns that stored base amounts are not converted", async () => {
    const user = userEvent.setup();
    renderSettings();
    await choose(user, "Default currency", "$ USD - US Dollar");
    await user.click(screen.getByRole("button", { name: "Save" }));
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
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalled());
    const message = mocks.toast.mock.calls[0][0];
    expect(message.title).toBe("The default currency cannot change yet");
    expect(message.description).toContain("1 invoice (INV-7), 1 project (Dubai launch)");
    expect(message.description).not.toContain("INV-8");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(mocks.saveSettings).not.toHaveBeenCalled();
  });
});

describe("Settings unsaved changes", () => {
  beforeEach(() => {
    mocks.user = { id: "admin-1", role: "admin" };
    mocks.settings = { ...SETTINGS };
    mocks.saveSettings.mockReset();
    mocks.saveSettings.mockResolvedValue({});
    mocks.records = { Invoice: [], Income: [], Project: [] };
  });

  const bar = () => screen.queryByRole("region", { name: "Unsaved changes" });

  it("shows the bar only after a change, and Discard puts the saved value back", async () => {
    const user = userEvent.setup();
    renderSettings("/settings/business");
    const name = await screen.findByLabelText("Workspace name");
    expect(bar()).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Save" })).not.toBeInTheDocument();
    await user.type(name, " Studio");
    expect(bar()).toHaveTextContent("You have unsaved changes");
    await user.click(within(bar()).getByRole("button", { name: "Discard" }));
    expect(name).toHaveValue("Pumpkin");
    expect(bar()).not.toBeInTheDocument();
  });

  it("saves only the changed fields, with the loaded values to check against", async () => {
    const user = userEvent.setup();
    renderSettings("/settings/business");
    await user.type(await screen.findByLabelText("Workspace name"), " Studio");
    await user.click(within(bar()).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(mocks.saveSettings).toHaveBeenCalledTimes(1));
    const [changes, options] = mocks.saveSettings.mock.calls[0];
    expect(changes).toEqual({ workspace_name: "Pumpkin Studio" });
    expect(options.baseline.workspace_name).toBe("Pumpkin");
  });

  it("a failed save keeps what was typed and shows the error", async () => {
    mocks.saveSettings.mockRejectedValue(new Error("Network down"));
    const user = userEvent.setup();
    renderSettings("/settings/business");
    const name = await screen.findByLabelText("Workspace name");
    await user.type(name, " Studio");
    await user.click(within(bar()).getByRole("button", { name: "Save" }));
    expect(await within(bar()).findByRole("alert")).toHaveTextContent("Network down");
    expect(name).toHaveValue("Pumpkin Studio");
    expect(bar()).toHaveTextContent("You have unsaved changes");
  });

  it("when a field was saved elsewhere, it saves nothing, keeps the edits and reloads", async () => {
    const { SaveConflictError } = await import("@/lib/unsavedChanges");
    mocks.saveSettings.mockRejectedValue(new SaveConflictError([{ key: "workspace_name", label: "Workspace name", value: "Pumpkin Media" }]));
    const user = userEvent.setup();
    renderSettings("/settings/business");
    const name = await screen.findByLabelText("Workspace name");
    await user.type(name, " Studio");
    await user.click(within(bar()).getByRole("button", { name: "Save" }));
    expect(await within(bar()).findByRole("alert")).toHaveTextContent("Workspace name is now “Pumpkin Media”");
    expect(mocks.reloadSettings).toHaveBeenCalled();
    expect(name).toHaveValue("Pumpkin Studio");
  });

  it("asks before leaving with unsaved changes, but not between sections of the same form", async () => {
    const user = userEvent.setup();
    renderSettings("/settings/business");
    await user.type(await screen.findByLabelText("Workspace name"), " Studio");
    const nav = screen.getByRole("navigation", { name: "Settings sections" });

    // Region and currency is part of the same form: no question, and the edit stays.
    await user.click(within(nav).getByRole("link", { name: "Region and currency" }));
    expect(await screen.findByRole("combobox", { name: "Default currency" })).toBeInTheDocument();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(bar()).toBeInTheDocument();

    await user.click(within(nav).getByRole("link", { name: "Security" }));
    const question = await screen.findByRole("alertdialog");
    expect(question).toHaveTextContent("Leave without saving?");
    expect(within(question).getByRole("button", { name: "Stay on this page" })).toHaveFocus();
    await user.click(within(question).getByRole("button", { name: "Stay on this page" }));
    expect(screen.queryByText("Account panel: security")).not.toBeInTheDocument();

    await user.click(within(nav).getByRole("link", { name: "Security" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Leave without saving" }));
    expect(await screen.findByText("Account panel: security")).toBeInTheDocument();
    expect(mocks.saveSettings).not.toHaveBeenCalled();
  });

  it("warns when closing the tab with unsaved changes", async () => {
    const user = userEvent.setup();
    renderSettings("/settings/business");
    await user.type(await screen.findByLabelText("Workspace name"), " Studio");
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });

  it("Sign-in shows the stored values, not the defaults, with no unsaved bar", async () => {
    mocks.auth.getAdmin.mockResolvedValue({ settings: { staff_invitations_enabled: false }, providers: {} });
    renderSettings("/settings/sign-in");
    expect(await screen.findByRole("switch", { name: "Staff invitations" })).not.toBeChecked();
    expect(bar()).not.toBeInTheDocument();
  });

  it("Sign-in uses the same bar and sends the stored values with only the change", async () => {
    mocks.auth.getAdmin.mockResolvedValue({
      settings: { google_login_enabled: true, email_password_enabled: true, email_verification_required: true, staff_invitations_enabled: true },
      providers: {},
    });
    mocks.auth.update.mockImplementation(async (settings) => ({ settings, providers: {} }));
    const user = userEvent.setup();
    renderSettings("/settings/sign-in");
    const toggle = await screen.findByRole("switch", { name: "Staff invitations" });
    expect(bar()).not.toBeInTheDocument();
    await user.click(toggle);
    await user.click(within(bar()).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(mocks.auth.update).toHaveBeenCalledTimes(1));
    expect(mocks.auth.update.mock.calls[0][0]).toEqual({
      google_login_enabled: true, email_password_enabled: true, email_verification_required: true, staff_invitations_enabled: false,
    });
    await waitFor(() => expect(bar()).not.toBeInTheDocument());
  });
});

describe("Settings status checks", () => {
  beforeEach(() => {
    mocks.user = { id: "admin-1", role: "admin" };
    mocks.settings = { ...SETTINGS };
  });

  it("Integrations shows Checking… until the real email status arrives", async () => {
    let answer;
    mocks.email.load.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    renderSettings("/settings/integrations");
    expect(await screen.findByText("Checking…")).toBeInTheDocument();
    expect(screen.queryByText("Not configured")).not.toBeInTheDocument();
    answer({ status: { configurationVerified: true } });
    expect(await screen.findByText("Working")).toBeInTheDocument();
    // The old line said outbound email was not configured, although it is.
    expect(screen.queryByText(/outbound email/i)).not.toBeInTheDocument();
  });

  it("Integrations names what email still needs", async () => {
    mocks.email.load.mockResolvedValue({ status: { configurationVerified: false, configurationIssues: ["Sender email not saved"] } });
    renderSettings("/settings/integrations");
    expect(await screen.findByText("Needs setup")).toBeInTheDocument();
    expect(screen.getByText(/Sender email not saved/)).toBeInTheDocument();
  });

  it("Integrations says it could not check, with Retry, when the check fails", async () => {
    mocks.email.load.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({ status: { configurationVerified: true } });
    const user = userEvent.setup();
    renderSettings("/settings/integrations");
    expect(await screen.findByText("Could not check")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Working")).toBeInTheDocument();
  });

  it("Sign-in shows Checking… while loading, never default switches or deployment advice", async () => {
    mocks.auth.getAdmin.mockReturnValue(new Promise(() => {}));
    renderSettings("/settings/sign-in");
    expect((await screen.findAllByText("Checking…")).length).toBeGreaterThan(0);
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();
    expect(screen.queryByText(/until the Supabase Edge Function is deployed/)).not.toBeInTheDocument();
  });

  it("Sign-in hides the switches when the settings could not be checked", async () => {
    mocks.auth.getAdmin.mockRejectedValue(new Error("offline"));
    renderSettings("/settings/sign-in");
    expect(await screen.findByText("The sign-in settings could not be checked, so they are not shown.")).toBeInTheDocument();
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();
    expect(screen.getByText("Could not check the sign-in providers.")).toBeInTheDocument();
  });
});

// The words the normal view must not use. Closed "Technical details" panels are left out.
const TECHNICAL = /supabase|\bRLS\b|row-level|edge function|database polic|GoTrue|WorkflowStage|\/auth\/v1|\/invite\/accept|\/reset-password|\/my-day|\/content-calendar/i;
function visibleText(container) {
  const copy = container.cloneNode(true);
  copy.querySelectorAll("details").forEach((panel) => panel.remove());
  return copy.textContent;
}

describe("Settings plain words", () => {
  beforeEach(() => {
    mocks.user = { id: "admin-1", role: "admin" };
    mocks.settings = { ...SETTINGS };
    mocks.auth.getAdmin.mockResolvedValue({
      settings: { google_login_enabled: true },
      providers: { google: true, email: true, emailVerificationRequired: true },
    });
  });

  for (const section of ["business", "region", "proposal-terms", "modules", "workflows", "team-access", "sign-in", "integrations", "import"]) {
    it(`${section} uses plain words outside Technical details`, async () => {
      const { container } = renderSettings(`/settings/${section}`);
      await screen.findByRole("navigation", { name: "Settings sections" });
      await waitFor(() => expect(screen.queryByText("Checking…")).not.toBeInTheDocument());
      expect(visibleText(container)).not.toMatch(TECHNICAL);
    });
  }

  it("keeps the technical names in a closed panel", async () => {
    const { container } = renderSettings("/settings/sign-in");
    expect((await screen.findAllByText("Turned on")).length).toBe(2);
    const panels = [...container.querySelectorAll("details")];
    expect(panels.length).toBeGreaterThan(0);
    expect(panels.every((panel) => !panel.open)).toBe(true);
    expect(panels.map((panel) => panel.textContent).join(" ")).toMatch(/Supabase OAuth callback/);
    expect(within(panels[0]).getByText("Technical details")).toBeInTheDocument();
  });

  it("shows a plain error, with the technical cause in the closed panel", async () => {
    const { technicalError } = await import("@/lib/technicalError");
    mocks.auth.getAdmin.mockRejectedValue(technicalError("The sign-in settings service is not set up on the server yet.", "The Supabase Edge Function manage-auth-settings is not deployed."));
    const { container } = renderSettings("/settings/sign-in");
    expect(await screen.findByText("The sign-in settings service is not set up on the server yet.")).toBeInTheDocument();
    expect(visibleText(container)).not.toMatch(TECHNICAL);
    expect([...container.querySelectorAll("details")].map((panel) => panel.textContent).join(" ")).toContain("manage-auth-settings is not deployed");
  });
});

describe("Settings > Business details", () => {
  beforeEach(() => {
    mocks.user = { id: "admin-1", role: "admin" };
    mocks.settings = { ...SETTINGS };
    mocks.saveSettings.mockReset();
    mocks.saveSettings.mockResolvedValue({});
  });
  const bar = () => screen.queryByRole("region", { name: "Unsaved changes" });

  it("saves the legal name, address, tax numbers and website, tidied", async () => {
    const user = userEvent.setup();
    renderSettings("/settings/business");
    await user.type(await screen.findByLabelText("Legal name"), "Pumpkin Media Pvt Ltd");
    await user.type(screen.getByLabelText("Address"), "12 Park Street");
    await user.type(screen.getByLabelText("GSTIN"), "32abcde1234f1z5");
    await user.type(screen.getByLabelText("UAE TRN"), "100123456700003");
    await user.type(screen.getByLabelText("Website"), "pumk.example");
    await user.click(within(bar()).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(mocks.saveSettings).toHaveBeenCalledTimes(1));
    expect(mocks.saveSettings.mock.calls[0][0]).toEqual({
      legal_name: "Pumpkin Media Pvt Ltd", business_address: "12 Park Street", gstin: "32ABCDE1234F1Z5", uae_trn: "100123456700003", website: "pumk.example",
    });
    // Bank details were not changed, so they were not sent.
    expect(mocks.bank.save).not.toHaveBeenCalled();
  });

  it("refuses a GSTIN that is not 15 characters, keeping what was typed", async () => {
    const user = userEvent.setup();
    renderSettings("/settings/business");
    await user.type(await screen.findByLabelText("GSTIN"), "32ABC");
    await user.click(within(bar()).getByRole("button", { name: "Save" }));
    expect(within(bar()).getByRole("alert")).toHaveTextContent("Check the GSTIN");
    expect(mocks.saveSettings).not.toHaveBeenCalled();
    expect(screen.getByLabelText("GSTIN")).toHaveValue("32ABC");
  });

  it("invoice prefixes: saves a valid one in capitals, refuses a clash with the proforma prefix", async () => {
    const user = userEvent.setup();
    renderSettings("/settings/invoices");
    const prefix = await screen.findByLabelText("Invoice number prefix");
    await user.clear(prefix);
    await user.type(prefix, "pi");
    await user.click(within(bar()).getByRole("button", { name: "Save" }));
    expect(within(bar()).getByRole("alert")).toHaveTextContent("Use different prefixes for invoices and proformas");
    expect(mocks.saveSettings).not.toHaveBeenCalled();
    await user.clear(prefix);
    await user.type(prefix, "pmt");
    expect(screen.getByText(/For example PMT\/\d{4}-\d{2}\/0001/)).toBeInTheDocument();
    await user.click(within(bar()).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(mocks.saveSettings).toHaveBeenCalledTimes(1));
    expect(mocks.saveSettings.mock.calls[0][0]).toEqual({ invoice_prefix: "PMT" });
  });

  it("saves bank details to the admin-only record, not to workspace settings", async () => {
    mocks.bank.load.mockResolvedValue({ available: true, bank: { ...EMPTY_BANK, uae_bank_name: "Emirates NBD" } });
    const user = userEvent.setup();
    renderSettings("/settings/business");
    const india = await screen.findByRole("group", { name: "India (INR invoices)" });
    await user.type(within(india).getByLabelText("IFSC"), "hdfc0001234");
    await user.click(within(bar()).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(mocks.bank.save).toHaveBeenCalledTimes(1));
    // The stored values, with only this change, tidied.
    expect(mocks.bank.save.mock.calls[0][0]).toMatchObject({ india_ifsc: "HDFC0001234", uae_bank_name: "Emirates NBD" });
    expect(mocks.saveSettings).not.toHaveBeenCalled();
    await waitFor(() => expect(bar()).not.toBeInTheDocument());
  });

  it("a failed bank save keeps what was typed and shows the error", async () => {
    mocks.bank.save.mockRejectedValue(new Error("Bank details could not be saved. Try again."));
    const user = userEvent.setup();
    renderSettings("/settings/business");
    const india = await screen.findByRole("group", { name: "India (INR invoices)" });
    await user.type(within(india).getByLabelText("Bank"), "HDFC Bank");
    await user.click(within(bar()).getByRole("button", { name: "Save" }));
    expect(await within(bar()).findByRole("alert")).toHaveTextContent("Bank details could not be saved");
    expect(within(india).getByLabelText("Bank")).toHaveValue("HDFC Bank");
  });

  it("says bank details are not set up yet before the migration runs", async () => {
    mocks.bank.load.mockResolvedValue({ available: false, bank: { ...EMPTY_BANK } });
    renderSettings("/settings/business");
    expect(await screen.findByText(/Bank details are not set up yet/)).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "India (INR invoices)" })).not.toBeInTheDocument();
  });

  it("staff never ask for bank details", async () => {
    mocks.user = { id: "staff-1", role: "staff" };
    renderSettings("/settings/business");
    expect(await screen.findByText("Account panel: profile")).toBeInTheDocument();
    expect(mocks.bank.load).not.toHaveBeenCalled();
    expect(screen.queryByText("Bank details")).not.toBeInTheDocument();
  });
});
