import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const mocks = vi.hoisted(() => ({ creates: [], updates: [], uploads: [], uploadError: null, createError: null, role: "user", toast: vi.fn() }));
vi.mock("@/lib/supabaseClient", () => ({
  supabase: null,
  isDevelopmentAuthBypass: false,
  isSupabaseConfigured: true,
  requireSupabase: () => ({
    storage: { from: (bucket) => ({ upload: async (path, file) => { mocks.uploads.push({ bucket, path, name: file.name }); return { error: mocks.uploadError }; } }) },
  }),
}));
vi.mock("@/lib/dataClient", () => ({
  db: { entities: { JobRequest: {
    create: async (data) => { if (mocks.createError) throw mocks.createError; mocks.creates.push(data); return data; },
    update: async (id, patch) => { mocks.updates.push([id, patch]); return { id, ...patch }; },
  } } },
}));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ user: { id: "staff-1", role: mocks.role } }) }));
vi.mock("@/lib/WorkspaceSettingsContext", () => ({ useWorkspaceSettings: () => ({ settings: { default_currency: "INR" } }) }));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: mocks.toast }) }));

import PasteFromWhatsAppDialog from "./PasteFromWhatsAppDialog";

// Staff are given only the clients they can already see.
const MY_CLIENTS = [{ id: "c1", company_name: "Kochi Foods", status: "active" }, { id: "c2", company_name: "Dubai Gold", currency: "AED", status: "active" }];

beforeEach(() => {
  Object.assign(mocks, { creates: [], updates: [], uploads: [], uploadError: null, createError: null, role: "user" });
  mocks.toast.mockReset();
});

async function choose(user, name) {
  await user.click(screen.getByRole("combobox", { name: "Client" }));
  await user.click(await screen.findByRole("option", { name }));
}

describe("Paste from WhatsApp", () => {
  it("lists only the clients given (the ones this person can see)", async () => {
    const user = userEvent.setup();
    render(<PasteFromWhatsAppDialog open onOpenChange={() => {}} clients={MY_CLIENTS} />);
    await user.click(screen.getByRole("combobox", { name: "Client" }));
    expect((await screen.findAllByRole("option")).map((option) => option.textContent)).toEqual(["Kochi Foods", "Dubai Gold"]);
  });

  it("staff save a submitted request marked From WhatsApp, with who added it and the files", async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    render(<PasteFromWhatsAppDialog open onOpenChange={onOpenChange} clients={MY_CLIENTS} />);
    await choose(user, "Dubai Gold");
    await user.type(screen.getByLabelText("Paste the message"), "Need 3 reels for the Eid sale, Arabic and English");
    await user.upload(screen.getByLabelText("Add photos or files"), new File(["x"], "offer.jpg", { type: "image/jpeg" }));
    await user.click(screen.getByRole("button", { name: "Save request" }));
    await vi.waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(mocks.creates[0]).toMatchObject({
      client_id: "c2", source: "whatsapp", added_by: "staff-1", status: "submitted", currency: "AED",
      title: "Need 3 reels for the Eid sale, Arabic…", description: "Need 3 reels for the Eid sale, Arabic and English", service_id: "",
    });
    expect(mocks.uploads).toEqual([expect.objectContaining({ bucket: "agency-customer-files", path: expect.stringMatching(new RegExp(`^${mocks.creates[0].id}/staff-1/`)), name: "offer.jpg" })]);
    expect(mocks.updates[0][1].attachments).toEqual([expect.objectContaining({ name: "offer.jpg", content_type: "image/jpeg" })]);
  });

  it("needs a client, and keeps what was typed when saving fails", async () => {
    mocks.createError = new Error("Network error");
    const user = userEvent.setup();
    render(<PasteFromWhatsAppDialog open onOpenChange={() => {}} clients={MY_CLIENTS} />);
    await user.type(screen.getByLabelText("Paste the message"), "Logo change");
    await user.click(screen.getByRole("button", { name: "Save request" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Choose the client.");
    await choose(user, "Kochi Foods");
    await user.click(screen.getByRole("button", { name: "Save request" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Network error");
    expect(screen.getByLabelText("Paste the message")).toHaveValue("Logo change");
  });

  it("if a file fails after the request is saved, it says so and closes, so it can't be saved twice", async () => {
    mocks.uploadError = { message: "storage down" };
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    render(<PasteFromWhatsAppDialog open onOpenChange={onOpenChange} clients={MY_CLIENTS} clientId="c1" />);
    await user.upload(screen.getByLabelText("Add photos or files"), new File(["x"], "menu.pdf", { type: "application/pdf" }));
    await user.click(screen.getByRole("button", { name: "Save request" }));
    await vi.waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Request saved, but a file failed", description: expect.stringContaining('"menu.pdf" could not be uploaded') }));
    expect(mocks.creates).toHaveLength(1);
    expect(mocks.creates[0]).toMatchObject({ client_id: "c1", title: "Request with files" });
  });

  it("a double tap saves one request, and says where it went", async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    render(<PasteFromWhatsAppDialog open onOpenChange={onOpenChange} clients={MY_CLIENTS} />);
    await choose(user, "Kochi Foods");
    await user.type(screen.getByLabelText("Paste the message"), "Poster for Sunday");
    const button = screen.getByRole("button", { name: "Save request" });
    // Two taps in the same instant, before the page can turn the button off.
    fireEvent.submit(button.closest("form"));
    fireEvent.submit(button.closest("form"));
    await vi.waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(mocks.creates).toHaveLength(1);
    expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ description: "Kochi Foods: it's on Client requests." }));
  });
});
