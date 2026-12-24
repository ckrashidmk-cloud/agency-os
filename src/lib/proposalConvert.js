// Converting an approved proposal. The project and the advance invoice get fixed
// ids worked out from the proposal's id. The database refuses a second record with
// the same id, so a double click, a second tab or a retry finds the first one
// instead of making another.
import { db as defaultDb } from "@/lib/dataClient";
import { localDateString } from "@/lib/income";
import { recordCurrency } from "@/lib/money";
import {
  PROPOSAL_SECTIONS, advanceAmount, advanceInvoiceIdForProposal, projectIdForProposal, proposalValue,
} from "@/lib/proposals";

const isDuplicate = (error) => error?.code === "23505" || /duplicate key/i.test(error?.message || "");

/** Get the record with this id, or create it; never two. Returns { record, created }. */
async function getOrCreate(entity, id, data) {
  const existing = await entity.get(id);
  if (existing) return { record: existing, created: false };
  try {
    return { record: await entity.create({ ...data, id }), created: true };
  } catch (error) {
    if (!isDuplicate(error)) throw error;
    const winner = await entity.get(id);
    if (!winner) throw error;
    return { record: winner, created: false };
  }
}

/** The project description: the scope, then the other filled-in sections. */
export function projectDescription(proposal) {
  return PROPOSAL_SECTIONS
    .filter((section) => section.key !== "terms" && String(proposal[section.key] || "").trim())
    .map((section) => (section.key === "scope" ? String(proposal.scope).trim() : `${section.label}: ${String(proposal[section.key]).trim()}`))
    .join("\n\n");
}

/**
 * Create the project for an approved proposal (once) and mark the proposal converted.
 * @returns {{ project: object, created: boolean }}
 */
export async function convertProposal(proposal, { db = defaultDb, today = localDateString() } = {}) {
  const { record: project, created } = await getOrCreate(db.entities.Project, projectIdForProposal(proposal.id), {
    name: proposal.title || proposal.proposal_number || "Project",
    client_id: proposal.client_id,
    description: projectDescription(proposal),
    budget: proposalValue(proposal),
    currency: recordCurrency(proposal),
    status: "active",
    start_date: today,
    proposal_id: proposal.id,
  });
  await db.entities.Proposal.update(proposal.id, {
    status: "converted",
    project_id: project.id,
    converted_at: proposal.converted_at || new Date().toISOString(),
  });
  return { project, created };
}

/**
 * Create the draft advance invoice for a converted proposal (once).
 * @returns {{ invoice: object, created: boolean }}
 */
export async function createAdvanceInvoice(proposal, project, { db = defaultDb, today = localDateString() } = {}) {
  const amount = advanceAmount(proposal);
  if (!(amount > 0)) throw new Error("Set an advance percentage on the proposal first.");
  const description = `Advance (${Number(proposal.advance_percent)}%) for ${proposal.title || proposal.proposal_number || "the proposal"}`;
  const { record: invoice, created } = await getOrCreate(db.entities.Invoice, advanceInvoiceIdForProposal(proposal.id), {
    // Numbered when it is marked as sent.
    invoice_number: "",
    invoice_type: "invoice",
    client_id: proposal.client_id,
    project_id: project?.id,
    proposal_id: proposal.id,
    billing_basis: "project",
    status: "draft",
    issue_date: today,
    items: [{ description, unit: "", hsn_sac: "", quantity: 1, rate: amount, amount }],
    subtotal: amount,
    discount_amount: 0,
    taxable_amount: amount,
    taxes: [],
    tax_amount: 0,
    total_amount: amount,
    advance_paid: 0,
    balance_due: amount,
    tax_enabled: false,
    currency: recordCurrency(proposal),
    notes: proposal.proposal_number ? `Advance for proposal ${proposal.proposal_number}.` : "Advance for the accepted proposal.",
  });
  await db.entities.Proposal.update(proposal.id, { advance_invoice_id: invoice.id });
  return { invoice, created };
}
