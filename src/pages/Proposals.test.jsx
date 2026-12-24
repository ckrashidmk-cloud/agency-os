import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";

const mocks = vi.hoisted(() => ({ rows: [], fail: false, updates: [] }));
vi.mock("@/lib/dataClient", () => ({ db: { entities: { Proposal: {
  list: async () => { if (mocks.fail) throw new Error("network down"); return mocks.rows; },
  update: async (id, patch) => { mocks.updates.push([id, patch]); return { id, ...patch }; },
  delete: async () => {},
} } } }));
vi.mock("@/hooks/useLookups", () => ({ useLookups: () => ({ clients: [], clientMap: { c1: { id: "c1", company_name: "Acme Corp" } }, userMap: {}, projectMap: {}, loaded: true }) }));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

import Proposals from "./Proposals";
import { localDateString } from "@/lib/income";
import { addDays } from "@/lib/proposals";

const today = localDateString();
const ROWS = [
  { id: "a", proposal_number: "PRO-2026-001", title: "Follow me up", client_id: "c1", status: "sent", follow_up_date: today, valid_until: addDays(today, 5), total: 1000, currency: "INR" },
  { id: "b", proposal_number: "PRO-2026-002", title: "Too late", client_id: "c1", status: "sent", valid_until: "2026-01-01", total: 2000, currency: "AED" },
  { id: "c", title: "Old one", client_id: "c1", status: "draft", amount: 3000 },
  { id: "t", title: "Calendar package", is_template: true, status: "draft", total: 8000 },
];

const renderAt = (path = "/proposals") => render(<MemoryRouter initialEntries={[path]}><Proposals /></MemoryRouter>);

beforeEach(() => {
  window.__AGENCY_OS_SETTINGS__ = { default_currency: "INR" };
  mocks.rows = ROWS;
  mocks.fail = false;
  mocks.updates = [];
});

describe("Proposals list", () => {
  it("shows proposals in their own currency, keeps older values, and lists templates apart", async () => {
    renderAt();
    expect(await screen.findByRole("button", { name: "All (3)" })).toBeInTheDocument();
    expect(screen.getByText(/AED\s?2,000\.00/)).toBeInTheDocument();
    expect(screen.getByText("₹3,000.00")).toBeInTheDocument();
    expect(screen.getByText("Not numbered yet")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Templates (1)" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Calendar package" })).toHaveAttribute("href", "/proposals/t");
    expect(screen.getByRole("combobox", { name: "New from template" })).toBeInTheDocument();
  });

  it("filters to proposals needing follow-up, and to expired ones, from the link", async () => {
    const user = userEvent.setup();
    renderAt("/proposals?filter=follow_up");
    expect(await screen.findByRole("button", { name: "Needs follow-up (1)" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("Follow me up")).toBeInTheDocument();
    expect(screen.queryByText("Too late")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Expired (1)" }));
    expect(screen.getByText("Too late")).toBeInTheDocument();
    expect(screen.getByText(/Expired on/)).toBeInTheDocument();
    expect(screen.queryByText("Follow me up")).not.toBeInTheDocument();
  });

  it("Mark as sent stores today's date", async () => {
    mocks.rows = [{ id: "d", title: "Fresh", client_id: "c1", status: "draft", valid_until: addDays(today, 10), total: 100 }];
    const user = userEvent.setup();
    renderAt();
    await user.click(await screen.findByRole("button", { name: "Mark as sent: Fresh" }));
    await waitFor(() => expect(mocks.updates).toEqual([["d", { status: "sent", sent_date: today }]]));
  });

  it("shows an error with Retry instead of 'No proposals yet' when loading fails", async () => {
    mocks.fail = true;
    renderAt();
    expect(await screen.findByText(/Couldn’t load proposals/)).toBeInTheDocument();
    expect(screen.queryByText("No proposals yet")).not.toBeInTheDocument();
  });
});
