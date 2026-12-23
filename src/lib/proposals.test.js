import { describe, it, expect } from "vitest";
import {
  addDays, advanceAmount, effectiveStatus, needsFollowUp, nextProposalNumber, proposalTotals,
  proposalValue, readFullProposal,
} from "./proposals";
import { needsAttention } from "./attention";

describe("proposal totals", () => {
  const items = [{ description: "Design", quantity: 2, rate: 5000 }, { description: "Print files", quantity: 1, rate: 1500 }];

  it("adds the line items; tax is off by default", () => {
    expect(proposalTotals({ items })).toMatchObject({ subtotal: 11500, discount: 0, tax: 0, total: 11500 });
  });

  it("takes the discount off first, then adds tax when it is on", () => {
    expect(proposalTotals({ items, discount_percent: 10, tax_enabled: true, tax_percent: 18 }))
      .toMatchObject({ subtotal: 11500, discount: 1150, tax: 1863, total: 12213 });
    // A tax rate with tax switched off adds nothing.
    expect(proposalTotals({ items, tax_enabled: false, tax_percent: 18 }).total).toBe(11500);
  });

  it("works out each line's amount", () => {
    expect(proposalTotals({ items }).lines.map((line) => line.amount)).toEqual([10000, 1500]);
  });

  it("works out the advance from the total", () => {
    expect(advanceAmount({ total: 12213, advance_percent: 50 })).toBe(6106.5);
    expect(advanceAmount({ total: 12213 })).toBe(0);
  });
});

describe("older proposals", () => {
  it("open with one line item holding their saved value, which is unchanged", () => {
    const old = readFullProposal({ id: "p1", title: "Q4 retainer", amount: 45000, notes: "Old scope", created_date: "2026-03-02T10:00:00Z" });
    expect(old.items).toEqual([{ description: "Q4 retainer", quantity: 1, rate: 45000 }]);
    expect(proposalTotals(old).total).toBe(45000);
    expect(old.scope).toBe("Old scope");
    expect(old.issue_date).toBe("2026-03-02");
    expect(proposalValue({ value: 3000 })).toBe(3000);
    expect(proposalValue({ amount: 2000 })).toBe(2000);
  });
});

describe("dates and statuses", () => {
  it("valid until defaults to 15 days after issue", () => {
    expect(addDays("2026-12-23", 15)).toBe("2027-01-07");
  });

  it("shows an open proposal past its valid-until date as expired, without changing approved ones", () => {
    expect(effectiveStatus({ status: "sent", valid_until: "2026-12-01" }, "2026-12-23")).toBe("expired");
    expect(effectiveStatus({ status: "draft", valid_until: "2026-12-01" }, "2026-12-23")).toBe("expired");
    expect(effectiveStatus({ status: "approved", valid_until: "2026-12-01" }, "2026-12-23")).toBe("approved");
    expect(effectiveStatus({ status: "sent", valid_until: "2026-12-23" }, "2026-12-23")).toBe("sent");
  });

  it("needs follow-up when sent with a follow-up date today or earlier", () => {
    expect(needsFollowUp({ status: "sent", follow_up_date: "2026-12-23" }, "2026-12-23")).toBe(true);
    expect(needsFollowUp({ status: "sent", follow_up_date: "2026-12-24" }, "2026-12-23")).toBe(false);
    expect(needsFollowUp({ status: "draft", follow_up_date: "2026-12-01" }, "2026-12-23")).toBe(false);
    expect(needsFollowUp({ status: "sent", follow_up_date: "2026-12-01", valid_until: "2026-12-10" }, "2026-12-23")).toBe(false);
  });
});

describe("Dashboard counts", () => {
  const proposals = [
    { id: "1", status: "sent", follow_up_date: "2026-12-20", valid_until: "2027-01-01" },
    { id: "2", status: "sent", valid_until: "2026-12-01" },
    { id: "3", status: "draft", valid_until: "2026-12-01", is_template: true },
  ];
  const now = new Date(2026, 11, 23, 10);

  it("admins see follow-ups and expired proposals, linking to the filtered list; templates are not counted", () => {
    const { items } = needsAttention({ isAdmin: true, userId: "a", lists: { tasks: [], posts: [], timeLogs: [], invitations: [], proposals }, now });
    expect(items).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: "proposal_follow_up", count: 1, to: "/proposals?filter=follow_up", label: "1 proposal needs a follow-up" }),
      expect.objectContaining({ key: "proposal_expired", count: 1, to: "/proposals?filter=expired", label: "1 proposal has expired" }),
    ]));
  });

  it("staff never get proposal counts", () => {
    const { items, unchecked } = needsAttention({ isAdmin: false, userId: "s", lists: { tasks: [], posts: [], timeLogs: [], proposals }, now });
    expect(items.some((item) => item.key.startsWith("proposal"))).toBe(false);
    expect(unchecked).toEqual([]);
  });

  it("reports proposals as not checked when they failed to load", () => {
    const { unchecked } = needsAttention({ isAdmin: true, userId: "a", lists: { tasks: [], posts: [], timeLogs: [], invitations: [] }, now });
    expect(unchecked).toEqual(["proposal follow-ups", "expired proposals"]);
  });
});

describe("proposal numbers", () => {
  it("comes from the database", async () => {
    const rpc = async (name) => ({ data: name === "next_proposal_number" ? "PRO-2026-007" : null, error: null });
    expect(await nextProposalNumber({ rpc })).toBe("PRO-2026-007");
  });

  it("is null before the migration is run, so a draft can still be saved", async () => {
    const rpc = async () => ({ data: null, error: { code: "PGRST202", message: "Could not find the function" } });
    expect(await nextProposalNumber({ rpc })).toBeNull();
  });

  it("passes on other errors", async () => {
    const rpc = async () => ({ data: null, error: { code: "42501", message: "Only an administrator can number proposals." } });
    await expect(nextProposalNumber({ rpc })).rejects.toMatchObject({ code: "42501" });
  });
});
