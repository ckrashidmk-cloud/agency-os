// The customer's own request in the portal: simple words, and comments once it is sent.
import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";

const mocks = vi.hoisted(() => ({ job: null, comments: [], added: [], toast: vi.fn() }));
vi.mock("@/lib/customerPortalService", () => ({
  customerPortalService: {
    getJob: async () => mocks.job,
    listWorkItems: async () => [],
    listDeliveries: async () => [],
    listJobHours: async () => [],
    listComments: async () => mocks.comments,
    addComment: async (jobId, text) => { mocks.added.push([jobId, text]); mocks.comments = [...mocks.comments, { id: `c${mocks.added.length}`, author_role: "customer", body: text }]; return "c"; },
    respondToQuote: async () => null,
    createPrivateFileSignedUrl: async () => "",
  },
}));
vi.mock("@/lib/supabaseClient", () => ({ supabase: null, isDevelopmentAuthBypass: false, isSupabaseConfigured: true, requireSupabase: () => ({}) }));
vi.mock("@/lib/dataClient", () => ({ db: { entities: {} } }));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ user: { id: "cust-1", role: "customer", client_record_id: "c1" } }) }));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: mocks.toast }) }));

import CustomerJobDetail from "./CustomerJobDetail";

const renderPage = () => render(
  <MemoryRouter initialEntries={["/portal/jobs/j1"]}><Routes><Route path="/portal/jobs/:jobId" element={<CustomerJobDetail />} /></Routes></MemoryRouter>,
);
const JOB = { id: "j1", client_id: "c1", title: "Menu card", description: "New menu", currency: "INR", attachments: [] };

beforeEach(() => { mocks.comments = []; mocks.added = []; });

describe("portal request detail", () => {
  it.each([
    ["submitted", {}, "Received"],
    ["quoted", { quote_decision: "pending", quote_amount: 4500 }, "Quote ready"],
    ["in_progress", {}, "In progress"],
    ["delivered", {}, "Delivered"],
    ["not_taken_up", {}, "Not taken up"],
  ])("status %s reads %s", async (status, extra, label) => {
    mocks.job = { ...JOB, status, ...extra };
    renderPage();
    expect(await screen.findByText(label, { selector: "span" })).toBeInTheDocument();
  });

  it("once work has started the customer can add a comment, shown as theirs; our replies as Our team", async () => {
    mocks.job = { ...JOB, status: "in_progress" };
    mocks.comments = [{ id: "a", author_role: "agency", body: "We start Monday" }];
    const user = userEvent.setup();
    renderPage();
    expect(await screen.findByText("We start Monday")).toBeInTheDocument();
    expect(screen.getByText("Our team:")).toBeInTheDocument();
    await user.type(screen.getByLabelText("Add a comment"), "Please use red");
    await user.click(screen.getByRole("button", { name: "Send comment" }));
    await waitFor(() => expect(mocks.added).toEqual([["j1", "Please use red"]]));
    expect(await screen.findByText("Please use red")).toBeInTheDocument();
    expect(screen.getByText("You:")).toBeInTheDocument();
    expect(screen.getByLabelText("Add a comment")).toHaveValue("");
  });

  it("no comments on a draft the customer has not sent", async () => {
    mocks.job = { ...JOB, status: "draft" };
    renderPage();
    await screen.findByText("Menu card");
    expect(screen.queryByLabelText("Add a comment")).toBeNull();
  });
});
