import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen } from "@testing-library/react";

vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ user: { id: "admin-1", role: "admin" } }) }));

import ProjectDialog from "./ProjectDialog";
import SalaryDialog from "@/components/staff/SalaryDialog";

const CLIENTS = [];

describe("money labels use the workspace currency", () => {
  beforeEach(() => { window.__AGENCY_OS_SETTINGS__ = { default_currency: "AED" }; });
  afterEach(() => { delete window.__AGENCY_OS_SETTINGS__; });

  it("shows the budget in the workspace currency", () => {
    render(<ProjectDialog open onOpenChange={() => {}} project={null} clients={CLIENTS} onSave={vi.fn()} />);
    expect(screen.getByText("Budget (AED)")).toBeInTheDocument();
    expect(screen.queryByText(/\(\$\)/)).not.toBeInTheDocument();
  });

  it("shows pay in the workspace currency when the staff member has none", () => {
    render(<SalaryDialog open onOpenChange={() => {}} staffUser={{ id: "u1", full_name: "Asha" }} onSave={vi.fn()} />);
    expect(screen.getByText("Hourly Rate (AED)")).toBeInTheDocument();
    expect(screen.getByText("Monthly Salary (AED)")).toBeInTheDocument();
    expect(screen.queryByText(/\(\$\)/)).not.toBeInTheDocument();
  });

  it("shows pay in the staff member's own currency when set", () => {
    render(<SalaryDialog open onOpenChange={() => {}} staffUser={{ id: "u1", full_name: "Asha", currency: "GBP" }} onSave={vi.fn()} />);
    expect(screen.getByText("Hourly Rate (GBP)")).toBeInTheDocument();
  });
});
