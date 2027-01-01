import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

const mocks = vi.hoisted(() => ({ leads: [], check: { status: "ok" }, enabled: true }));
vi.mock("@/lib/supabaseClient", () => ({ supabase: { rpc: vi.fn() }, isDevelopmentAuthBypass: false, isSupabaseConfigured: true }));
vi.mock("@/lib/schemaCheck", async (original) => ({ ...(await original()), checkSchemaOnce: async () => mocks.check }));
vi.mock("@/lib/dataClient", () => ({ db: { entities: { Lead: { list: async () => mocks.leads } } } }));
vi.mock("@/lib/WorkspaceSettingsContext", () => ({ useWorkspaceSettings: () => ({ isModuleEnabled: () => mocks.enabled }) }));

import MyLeadFollowUps from "./MyLeadFollowUps";
import { addDaysISO, todayISO } from "@/lib/format";

beforeEach(() => {
  window.__AGENCY_OS_SETTINGS__ = { default_currency: "INR", timezone: "Asia/Kolkata" };
  mocks.check = { status: "ok" };
  mocks.enabled = true;
  const today = todayISO();
  mocks.leads = [
    { id: "a", name: "Anu", stage: "new", owner_id: "me", next_follow_up: today },
    { id: "b", name: "Bala", stage: "meeting", owner_id: "x", helper_ids: ["me"], next_follow_up: addDaysISO(today, -3) },
    { id: "c", name: "Chitra", stage: "new", owner_id: "x", next_follow_up: addDaysISO(today, -1) },
    { id: "d", name: "Dev", stage: "new", owner_id: "me", next_follow_up: addDaysISO(today, 2) },
  ];
});

const renderIt = (role = "user") => render(<MemoryRouter><MyLeadFollowUps user={{ id: "me", role }} /></MemoryRouter>);

describe("My Day lead follow-ups", () => {
  it("lists only your own follow-ups due, overdue first, with Quick add", async () => {
    renderIt();
    const list = await screen.findByRole("list", { name: "Lead follow-ups due" });
    expect(within(list).getAllByRole("link").map((link) => link.textContent)).toEqual([expect.stringMatching(/^Bala.*Overdue/), expect.stringMatching(/^Anu.*Today/)]);
    expect(screen.getByRole("button", { name: "Quick add lead" })).toBeInTheDocument();
  });

  it("staff: shown without the database check (admins only), even when it cannot run", async () => {
    mocks.check = { status: "unknown" };
    renderIt("user");
    expect(await screen.findByRole("list", { name: "Lead follow-ups due" })).toBeInTheDocument();
  });

  it("an admin: shows nothing before the database update, or when Leads is switched off", async () => {
    mocks.check = { status: "missing", migrations: ["20270112000000_leads.sql"] };
    const { container, unmount } = renderIt("admin");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(container).toBeEmptyDOMElement();
    unmount();
    mocks.check = { status: "ok" };
    mocks.enabled = false;
    const second = renderIt("admin");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(second.container).toBeEmptyDOMElement();
  });
});
