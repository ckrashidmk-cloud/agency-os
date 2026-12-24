import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";

const mocks = vi.hoisted(() => ({ user: { id: "admin-1", role: "admin" }, check: { status: "ok" }, rateReads: 0 }));
vi.mock("@/lib/supabaseClient", () => ({ supabase: { rpc: vi.fn() }, isDevelopmentAuthBypass: false, isSupabaseConfigured: true }));
vi.mock("@/lib/schemaCheck", async (original) => ({ ...(await original()), checkSchemaOnce: async () => mocks.check }));
vi.mock("@/lib/dataClient", () => ({
  db: { entities: {
    Service: { list: async () => [{ id: "s1", name: "Reels editing", default_unit: "reel", pricing_type: "fixed", default_amount: null }] },
    ServiceRate: { list: async () => { mocks.rateReads += 1; return [{ id: "s1", service_id: "s1", rate: 2500 }]; } },
  } },
}));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ user: mocks.user }) }));

import Services from "./Services";

beforeEach(() => {
  window.__AGENCY_OS_SETTINGS__ = { default_currency: "INR" };
  mocks.rateReads = 0;
  mocks.check = { status: "ok" };
});

describe("Services page", () => {
  it("admins see each service's unit and its admin-only rate", async () => {
    mocks.user = { id: "admin-1", role: "admin" };
    render(<Services />);
    expect(await screen.findByText("₹2,500.00")).toBeInTheDocument();
    expect(screen.getByText("reel")).toBeInTheDocument();
  });

  it("staff see the unit but no amounts, and never ask for the rates", async () => {
    mocks.user = { id: "staff-1", role: "staff" };
    render(<Services />);
    expect(await screen.findByText("reel")).toBeInTheDocument();
    expect(screen.queryByText("Default Amount")).not.toBeInTheDocument();
    expect(screen.queryByText("₹2,500.00")).not.toBeInTheDocument();
    expect(mocks.rateReads).toBe(0);
  });
});
