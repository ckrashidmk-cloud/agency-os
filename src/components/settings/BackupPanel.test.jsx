import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";

const mocks = vi.hoisted(() => ({ user: { id: "admin-1", role: "admin", email: "admin@example.com" }, check: { status: "ok" } }));
vi.mock("@/lib/supabaseClient", () => ({ supabase: {}, requireSupabase: () => ({}), isDevelopmentAuthBypass: false, isSupabaseConfigured: true }));
vi.mock("@/lib/schemaCheck", async (original) => ({ ...(await original()), checkSchemaOnce: async () => mocks.check }));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ user: mocks.user }) }));
vi.mock("@/lib/WorkspaceSettingsContext", () => ({ useWorkspaceSettings: () => ({ settings: { workspace_name: "Sample agency" } }) }));

import BackupPanel from "./BackupPanel";
import { BackupError } from "@/lib/backup";

const daysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString();
const renderPanel = (props) => render(<MemoryRouter><BackupPanel {...props} /></MemoryRouter>);

describe("Settings > Backup", () => {
  beforeEach(() => { mocks.check = { status: "ok" }; });

  it("warns that a backup holds private data, and shows the last backup", async () => {
    renderPanel({ loadLast: async () => ({ records: { finished_at: daysAgo(2), started_by_email: "admin@example.com" }, files: null }) });
    expect(await screen.findByText(/by admin@example\.com/)).toBeInTheDocument();
    expect(screen.getByRole("note")).toHaveTextContent(/salaries and payslips, bank details/);
    expect(screen.queryByText(/Back up at least every 7 days/)).not.toBeInTheDocument();
  });

  it("reminds when the last backup is 7 or more days old, or there is none", async () => {
    const { unmount } = renderPanel({ loadLast: async () => ({ records: { finished_at: daysAgo(8) }, files: null }) });
    expect(await screen.findByText(/It is 8 days old\. Back up at least every 7 days\./)).toBeInTheDocument();
    unmount();
    renderPanel({ loadLast: async () => ({ records: null, files: null }) });
    expect(await screen.findByText("Make the first backup now.")).toBeInTheDocument();
  });

  it("shows the error and gives no file when the backup is incomplete", async () => {
    const downloadRecords = vi.fn(async () => { throw new BackupError("Records changed while the backup ran, so it is not complete. Nothing was downloaded.", { technical: "agency_records: 10 at the start, 9 read" }); });
    renderPanel({ downloadRecords, loadLast: async () => ({ records: null, files: null }) });
    await userEvent.click(await screen.findByRole("button", { name: /Download backup/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent("The backup did not finish. Nothing incomplete was given as a backup.");
    expect(screen.getByRole("alert")).toHaveTextContent(/Nothing was downloaded/);
    expect(downloadRecords).toHaveBeenCalledWith(expect.objectContaining({ workspaceName: "Sample agency", user: mocks.user }));
  });

  it("says what it downloaded", async () => {
    const downloadFiles = vi.fn(async ({ onProgress }) => { onProgress({ part: 1, parts: 2, doneFiles: 1, totalFiles: 4, doneBytes: 10, totalBytes: 40 }); return { files: 4, bytes: 3145728, parts: 2 }; });
    renderPanel({ downloadFiles, loadLast: async () => ({ records: null, files: null }) });
    await userEvent.click(await screen.findByRole("button", { name: /Download stored files/ }));
    expect(await screen.findByText("Downloaded 4 files (3.0 MB) in 2 parts.")).toBeInTheDocument();
  });

  it("asks for the database update before it can be used", async () => {
    mocks.check = { status: "missing", migrations: ["20270120000000_backups.sql"] };
    renderPanel({ loadLast: async () => ({ records: null, files: null }) });
    expect(await screen.findByText("Database update needed")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Download backup/ })).not.toBeInTheDocument();
  });
});
