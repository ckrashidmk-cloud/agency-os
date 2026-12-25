import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";

const mocks = vi.hoisted(() => ({ jobs: [], creates: [], updates: [], uploads: [], uploadFail: false, toast: vi.fn() }));
vi.mock("@/lib/customerPortalService", () => ({
  customerPortalService: {
    listJobs: async () => mocks.jobs,
    listServices: async () => [{ id: "s1", name: "Social media posters" }],
    listClientProfile: async () => ({ currency: "INR" }),
    createJob: async (data) => { const job = { id: `job-${mocks.creates.length + 1}`, ...data }; mocks.creates.push(job); return job; },
    updateJob: async (id, patch) => { mocks.updates.push([id, patch]); return { id, ...patch }; },
    uploadPrivateFile: async (file, jobId) => {
      if (mocks.uploadFail) throw new Error("Upload failed");
      mocks.uploads.push([file.name, jobId]);
      return { key: `${jobId}/u/${file.name}`, name: file.name, size: file.size, content_type: file.type };
    },
  },
}));
vi.mock("@/lib/supabaseClient", () => ({ supabase: null, isDevelopmentAuthBypass: false, isSupabaseConfigured: true, requireSupabase: () => ({}) }));
vi.mock("@/lib/dataClient", () => ({ db: { entities: {} } }));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ user: { id: "cust-1", role: "customer", client_record_id: "c1" } }) }));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: mocks.toast }) }));

import CustomerJobs from "./CustomerJobs";

beforeEach(() => {
  Object.assign(mocks, { jobs: [], creates: [], updates: [], uploads: [], uploadFail: false });
});

const renderPage = () => render(<MemoryRouter><CustomerJobs /></MemoryRouter>);

describe("portal: new job request", () => {
  it("uses the simple form, with title, service, budget and deadline under More details, all optional", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "New job request" }));
    expect(screen.getByLabelText("What do you need?")).toBeInTheDocument();
    expect(screen.getByLabelText("Add photos or files")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Record voice note" })).toBeInTheDocument();
    const details = screen.getByText("More details (optional)").closest("details");
    expect(details).not.toHaveAttribute("open");
    for (const label of ["Title", "Service", "Budget (₹)", "Deadline"]) expect(screen.getByLabelText(label)).not.toBeRequired();
  });

  it("sends with only a message: titled from its first words, no service needed", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "New job request" }));
    await user.type(screen.getByLabelText("What do you need?"), "Please make a Christmas offer poster with our new menu");
    await user.click(screen.getByRole("button", { name: "Send request" }));
    await vi.waitFor(() => expect(mocks.updates.at(-1)?.[1]).toMatchObject({ status: "submitted" }));
    expect(mocks.creates[0]).toMatchObject({ title: "Please make a Christmas offer poster with our…", description: "Please make a Christmas offer poster with our new menu", service_id: "", client_id: "c1", status: "draft" });
  });

  it("asks for a message or file, and keeps what was typed when an upload fails; trying again does not add a second request", async () => {
    mocks.uploadFail = true;
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "New job request" }));
    await user.click(screen.getByRole("button", { name: "Send request" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Write what you need, or add a file or voice note.");
    await user.type(screen.getByLabelText("What do you need?"), "New logo");
    await user.upload(screen.getByLabelText("Add photos or files"), new File(["x"], "sketch.jpg", { type: "image/jpeg" }));
    await user.click(screen.getByRole("button", { name: "Send request" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Upload failed");
    expect(screen.getByLabelText("What do you need?")).toHaveValue("New logo");
    mocks.uploadFail = false;
    await user.click(screen.getByRole("button", { name: "Send request" }));
    await vi.waitFor(() => expect(mocks.updates.at(-1)?.[1]).toMatchObject({ status: "submitted" }));
    expect(mocks.creates).toHaveLength(1);
    expect(mocks.uploads).toEqual([["sketch.jpg", "job-1"]]);
  });
});
