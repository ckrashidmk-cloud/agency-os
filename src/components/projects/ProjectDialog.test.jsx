import React from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen } from "@testing-library/react";

vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ user: { id: "admin-1", role: "admin" } }) }));
vi.mock("@/lib/WorkspaceSettingsContext", () => ({ useWorkspaceSettings: () => ({ settings: {}, saveSettings: async () => ({}) }) }));

import ProjectDialog from "./ProjectDialog";
import SalaryDialog from "@/components/staff/SalaryDialog";
import IncomeDialog from "@/components/income/IncomeDialog";
import ExpenseDialog from "@/components/expenses/ExpenseDialog";

const NONE = [];
const setSettings = (settings) => { window.__AGENCY_OS_SETTINGS__ = settings; };
afterEach(() => { delete window.__AGENCY_OS_SETTINGS__; });

describe("money labels follow the workspace currency setting", () => {
  it("shows the symbol by default", () => {
    setSettings({ default_currency: "INR" });
    render(<ProjectDialog open onOpenChange={() => {}} project={null} clients={NONE} onSave={vi.fn()} />);
    expect(screen.getByText("Budget (₹)")).toBeInTheDocument();
  });

  it("shows the code when chosen", () => {
    setSettings({ default_currency: "INR", currency_display: "code" });
    render(<ProjectDialog open onOpenChange={() => {}} project={null} clients={NONE} onSave={vi.fn()} />);
    expect(screen.getByText("Budget (INR)")).toBeInTheDocument();
  });

  it("shows AED as AED", () => {
    setSettings({ default_currency: "AED" });
    render(<ProjectDialog open onOpenChange={() => {}} project={null} clients={NONE} onSave={vi.fn()} />);
    expect(screen.getByText("Budget (AED)")).toBeInTheDocument();
    expect(screen.queryByText(/\(\$\)/)).not.toBeInTheDocument();
  });

  it("salary uses the workspace currency when the staff member has none", () => {
    setSettings({ default_currency: "INR" });
    render(<SalaryDialog open onOpenChange={() => {}} staffUser={{ id: "u1", full_name: "Asha" }} onSave={vi.fn()} />);
    expect(screen.getByText("Hourly Rate (₹)")).toBeInTheDocument();
    expect(screen.getByText("Monthly Salary (₹)")).toBeInTheDocument();
  });

  it("salary keeps the staff member's own currency, shown the chosen way", () => {
    setSettings({ default_currency: "INR" });
    const { unmount } = render(<SalaryDialog open onOpenChange={() => {}} staffUser={{ id: "u1", full_name: "Asha", currency: "GBP" }} onSave={vi.fn()} />);
    expect(screen.getByText("Hourly Rate (£)")).toBeInTheDocument();
    unmount();
    setSettings({ default_currency: "INR", currency_display: "code" });
    render(<SalaryDialog open onOpenChange={() => {}} staffUser={{ id: "u1", full_name: "Asha", currency: "GBP" }} onSave={vi.fn()} />);
    expect(screen.getByText("Hourly Rate (GBP)")).toBeInTheDocument();
  });

  it("income and expense amounts no longer hard-code ₹", () => {
    setSettings({ default_currency: "USD" });
    const { unmount } = render(<IncomeDialog open onOpenChange={() => {}} clients={NONE} invoices={NONE} onSave={vi.fn()} />);
    expect(screen.getByText("Amount ($) *")).toBeInTheDocument();
    unmount();
    render(<ExpenseDialog open onOpenChange={() => {}} projects={NONE} onSave={vi.fn()} />);
    expect(screen.getByText("Amount ($)")).toBeInTheDocument();
    expect(screen.queryByText(/₹/)).not.toBeInTheDocument();
  });
});
