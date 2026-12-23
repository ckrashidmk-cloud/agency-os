// Proposals: totals, statuses, follow-up, numbering and the convert step's fixed ids.
// Proposals are admin-only records (entity "Proposal"). Templates are Proposal
// records with is_template: true, so the same admin-only rule covers them.
import { supabase } from "@/lib/supabaseClient";
import { readProposal } from "@/lib/recordFields";
import { localDateString } from "@/lib/income";

export const PROPOSAL_STATUSES = ["draft", "sent", "approved", "rejected", "expired", "converted"];
export const PROPOSAL_VALID_DAYS = 15;

/** The text sections, in the order they are edited and printed. */
export const PROPOSAL_SECTIONS = [
  { key: "scope", label: "Scope", rows: 4 },
  { key: "included", label: "Included", rows: 3 },
  { key: "not_included", label: "Not included", rows: 3 },
  { key: "client_provides", label: "Client provides", rows: 3 },
  { key: "delivery_time", label: "Delivery time", rows: 1 },
  { key: "revision_rounds", label: "Revision rounds", rows: 1 },
  { key: "terms", label: "Terms", rows: 4 },
];

const round2 = (value) => Math.round((Number(value) + Number.EPSILON) * 100) / 100;
const number = (value) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};
const percent = (value) => Math.min(100, Math.max(0, number(value)));

export function addDays(isoDate, days) {
  const [year, month, day] = String(isoDate || localDateString()).split("-").map(Number);
  return localDateString(new Date(year, month - 1, day + days));
}

export function makeLineItem(item = {}) {
  return {
    description: item.description ?? "",
    quantity: item.quantity ?? 1,
    rate: item.rate ?? 0,
  };
}

/**
 * Subtotal, discount, tax and total. Discount comes off first; tax (off by
 * default) is added on what is left.
 */
export function proposalTotals({ items = [], discount_percent, tax_enabled, tax_percent } = {}) {
  const lines = items.map((item) => ({ ...item, amount: round2(number(item.quantity) * number(item.rate)) }));
  const subtotal = round2(lines.reduce((sum, item) => sum + item.amount, 0));
  const discount = round2(subtotal * percent(discount_percent) / 100);
  const taxable = round2(subtotal - discount);
  const tax = tax_enabled ? round2(taxable * percent(tax_percent) / 100) : 0;
  return { lines, subtotal, discount, tax, total: round2(taxable + tax) };
}

/**
 * A proposal ready for the page, whatever form it was saved in. An older one with
 * only a value gets one line item holding that value, so its total is unchanged.
 */
export function readFullProposal(record = {}) {
  const proposal = readProposal(record);
  const savedValue = number(proposal.value);
  const items = Array.isArray(proposal.items) && proposal.items.length
    ? proposal.items.map(makeLineItem)
    : [makeLineItem({ description: proposal.title || "", quantity: 1, rate: savedValue })];
  return {
    ...proposal,
    items,
    issue_date: proposal.issue_date || String(proposal.created_date || "").slice(0, 10) || "",
    total: proposal.total ?? savedValue,
  };
}

/** The proposal's total for lists and totals: the saved total, else the older value. */
export function proposalValue(proposal) {
  return number(proposal?.total ?? proposal?.value ?? proposal?.amount);
}

/** True when an open proposal (draft or sent) is past its valid-until date. */
export function isPastValidUntil(proposal, today = localDateString()) {
  return Boolean(proposal?.valid_until) && proposal.valid_until < today;
}

/**
 * The status to show. A draft or sent proposal past its valid-until date shows as
 * expired; the stored status is not rewritten.
 */
export function effectiveStatus(proposal, today = localDateString()) {
  const status = proposal?.status || "draft";
  if ((status === "draft" || status === "sent") && isPastValidUntil(proposal, today)) return "expired";
  return status;
}

/** Sent, not expired, with a follow-up date of today or earlier. */
export function needsFollowUp(proposal, today = localDateString()) {
  return effectiveStatus(proposal, today) === "sent"
    && Boolean(proposal.follow_up_date)
    && proposal.follow_up_date <= today;
}

export function isRealProposal(record) {
  return !record?.is_template;
}

/** Fixed ids for what Convert creates, so a second click can never make another. */
export const projectIdForProposal = (proposalId) => `proposal-${proposalId}-project`;
export const advanceInvoiceIdForProposal = (proposalId) => `proposal-${proposalId}-advance`;

export function advanceAmount(proposal) {
  return round2(proposalValue(proposal) * percent(proposal?.advance_percent) / 100);
}

/**
 * The next proposal number from the database (PRO-2026-001). Returns null when
 * the numbering migration has not been run yet, so a draft can still be saved.
 */
export async function nextProposalNumber(client = supabase) {
  if (!client?.rpc) return null;
  const { data, error } = await client.rpc("next_proposal_number");
  if (error) {
    if (error.code === "PGRST202") return null;
    throw error;
  }
  return data || null;
}
