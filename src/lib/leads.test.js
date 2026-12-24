import { describe, it, expect, beforeEach } from "vitest";
import { canSeeValue, clientFromLead, duplicateClients, followUpsDue, leadProblem, leadsBySource, quickLead, wonWithoutClient } from "./leads";

beforeEach(() => { window.__AGENCY_OS_SETTINGS__ = { default_currency: "INR", timezone: "Asia/Kolkata" }; });

const TODAY = "2026-12-25";
const leads = [
  { id: "a", name: "Anu", stage: "new", owner_id: "me", next_follow_up: "2026-12-25" },
  { id: "b", name: "Bala", stage: "contacted", owner_id: "other", helper_ids: ["me"], next_follow_up: "2026-12-20" },
  { id: "c", name: "Chitra", stage: "meeting", owner_id: "other", next_follow_up: "2026-12-24" },
  { id: "d", name: "Dev", stage: "won", owner_id: "me", next_follow_up: "2026-12-01" },
  { id: "e", name: "Esha", stage: "new", owner_id: "me", next_follow_up: "2026-12-30" },
];

describe("follow-ups", () => {
  it("staff: their own and helped-on open leads, due today or overdue", () => {
    const due = followUpsDue(leads, { today: TODAY, userId: "me" });
    expect(due.today.map((lead) => lead.id)).toEqual(["a"]);
    expect(due.overdue.map((lead) => lead.id)).toEqual(["b"]);
  });

  it("admins: every open lead; won and lost leads never count", () => {
    const due = followUpsDue(leads, { today: TODAY, userId: "admin", isAdmin: true });
    expect(due.overdue.map((lead) => lead.id)).toEqual(["b", "c"]);
    expect(followUpsDue(leads, { today: TODAY, userId: "me", isAdmin: true, onlyMine: true }).overdue.map((lead) => lead.id)).toEqual(["b"]);
  });
});

describe("rules", () => {
  it("value: admins and the owner only; helpers never", () => {
    expect(canSeeValue(leads[1], { isAdmin: false, userId: "me" })).toBe(false);
    expect(canSeeValue(leads[1], { isAdmin: false, userId: "other" })).toBe(true);
    expect(canSeeValue(leads[1], { isAdmin: true, userId: "x" })).toBe(true);
  });

  it("lost needs a reason; a name or company is needed", () => {
    expect(leadProblem({ name: "Anu", owner_id: "me", stage: "lost" })).toBe("Give a reason when a lead is lost.");
    expect(leadProblem({ name: "Anu", owner_id: "me", stage: "lost", lost_reason: "Budget" })).toBe("");
    expect(leadProblem({ owner_id: "me" })).toBe("Enter a name or company.");
  });

  it("quick add: you own it, follow up tomorrow by default", () => {
    expect(quickLead({ name: " Anu ", phone: "98470 12345", service: "Logo" }, { userId: "me", today: TODAY })).toMatchObject({ name: "Anu", owner_id: "me", next_follow_up: "2026-12-26", stage: "new", helper_ids: [] });
  });
});

describe("clients from leads", () => {
  const clients = [
    { id: "c1", company_name: "Kochi Foods", phone: "+91 98470 12345", email: "hello@kochifoods.in" },
    { id: "c2", company_name: "Other", whatsapp_number: "0501234567", email: "" },
  ];

  it("warns when a client already has the phone, WhatsApp or email", () => {
    expect(duplicateClients({ phone: "9847012345" }, clients).map((row) => [row.client.id, row.matches])).toEqual([["c1", ["phone"]]]);
    expect(duplicateClients({ email: "HELLO@kochifoods.in" }, clients).map((row) => row.matches)).toEqual([["email"]]);
    expect(duplicateClients({ whatsapp: "+971 50 123 4567" }, clients).map((row) => row.client.id)).toEqual(["c2"]);
    expect(duplicateClients({ phone: "12" }, clients)).toEqual([]);
  });

  it("copies the details, with a fixed id so it is made once", () => {
    expect(clientFromLead({ id: "L1", name: "Anu", company: "Kochi Foods", phone: "1234567", email: "a@b.in", service: "Logo", source: "instagram" }, { currency: "AED" })).toEqual({
      id: "client-from-lead-L1", company_name: "Kochi Foods", contact_person: "Anu", phone: "1234567", whatsapp_number: "", email: "a@b.in",
      status: "active", currency: "AED", notes: "Service: Logo\nFrom lead (Instagram).", lead_id: "L1",
    });
    expect(clientFromLead({ id: "L2", name: "Solo" }, { currency: "INR" })).toMatchObject({ company_name: "Solo", contact_person: "", currency: null });
    expect(wonWithoutClient([...leads, { id: "f", stage: "won", client_id: "c1" }]).map((lead) => lead.id)).toEqual(["d"]);
  });
});

describe("leads by source", () => {
  it("added, won, lost, win rate and value won in the workspace currency; others apart", () => {
    const range = { from: "2026-12-01", to: "2026-12-31" };
    const list = [
      { id: "1", source: "instagram", stage: "won", closed_on: "2026-12-10", created_date: "2026-11-20T10:00:00Z" },
      { id: "2", source: "instagram", stage: "lost", closed_on: "2026-12-11", created_date: "2026-12-02T10:00:00Z", lost_reason: "Budget" },
      { id: "3", source: "instagram", stage: "won", closed_on: "2026-12-12", created_date: "2026-12-03T10:00:00Z" },
      { id: "4", source: "referral", stage: "new", created_date: "2026-12-04T10:00:00Z" },
      { id: "5", source: "referral", stage: "won", closed_on: "2026-11-30", created_date: "2026-11-01T10:00:00Z" },
    ];
    const values = [{ lead_id: "1", amount: 50000, currency: "INR" }, { lead_id: "3", amount: 4000, currency: "AED" }];
    const { rows, total } = leadsBySource(list, values, range, { currency: "INR" });
    expect(rows.map((row) => [row.label, row.added.length, row.won.length, row.lost.length, row.winRate, row.valueWon])).toEqual([
      ["Referral", 1, 0, 0, null, 0],
      ["Instagram", 2, 2, 1, 66.7, 50000],
    ]);
    expect(total).toMatchObject({ valueWon: 50000, winRate: 66.7 });
    expect(total.other.map((lead) => lead.id)).toEqual(["3"]);
  });
});
