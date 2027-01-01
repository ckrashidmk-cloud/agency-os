import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

const mocks = vi.hoisted(() => ({ check: vi.fn() }));
vi.mock("@/lib/schemaCheck", async (original) => ({ ...(await original()), checkSchemaOnce: mocks.check }));

import { useMigrationReady } from "./useMigrationReady";

const LEADS = "20270112000000_leads.sql";
function Probe({ user }) {
  return <p>{useMigrationReady(user, LEADS).state}</p>;
}

beforeEach(() => {
  mocks.check.mockReset();
});

describe("useMigrationReady: the database check is for admins only", () => {
  it("admin: runs the check and gives its answer", async () => {
    mocks.check.mockResolvedValue({ status: "missing", migrations: [LEADS] });
    render(<Probe user={{ id: "a1", role: "admin" }} />);
    expect(await screen.findByText("missing")).toBeInTheDocument();
    expect(mocks.check).toHaveBeenCalledWith("a1");
  });

  it("admin: a check that could not run is 'unknown'", async () => {
    mocks.check.mockResolvedValue({ status: "unknown" });
    render(<Probe user={{ id: "a1", role: "admin" }} />);
    expect(await screen.findByText("unknown")).toBeInTheDocument();
  });

  it("staff and customers: never call the check (it is refused for them), and are ready", async () => {
    mocks.check.mockResolvedValue({ status: "unknown" });
    render(<><Probe user={{ id: "s1", role: "user" }} /><Probe user={{ id: "c1", role: "customer" }} /></>);
    expect(screen.getAllByText("ready")).toHaveLength(2);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(mocks.check).not.toHaveBeenCalled();
  });

  it("nobody known yet: waits, without calling the check", async () => {
    render(<Probe user={null} />);
    expect(screen.getByText("checking")).toBeInTheDocument();
    await waitFor(() => expect(mocks.check).not.toHaveBeenCalled());
  });
});
