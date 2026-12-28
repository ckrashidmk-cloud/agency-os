// The Client requests number in the side menu.
import React from "react";
import { describe, it, expect, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";

const db = vi.hoisted(() => ({ count: 3, calls: 0 }));
vi.mock("@/lib/supabaseClient", () => {
  const builder = { select: () => builder, eq: () => builder, then: (resolve) => { db.calls += 1; return Promise.resolve({ count: db.count, error: null }).then(resolve); } };
  return { requireSupabase: () => ({ from: () => builder }) };
});

import { requestsChanged, useNewRequestCount } from "./useNewRequestCount";

function Badge() { return <output aria-label="count">{useNewRequestCount(true, "/client-requests")}</output>; }

describe("the Client requests count in the menu", () => {
  it("updates straight after a request changes, without opening another page", async () => {
    render(<Badge />);
    expect(await screen.findByText("3")).toBeInTheDocument();
    const before = db.calls;
    db.count = 2; // Not now moved one out of New.
    await act(async () => { requestsChanged(); });
    expect(await screen.findByText("2")).toBeInTheDocument();
    expect(db.calls).toBe(before + 1);
  });
});
