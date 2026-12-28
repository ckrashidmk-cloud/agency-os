import { db } from "@/lib/dataClient";
import { todayISO } from "@/lib/format";
import { clientFromLead, leadClientId, leadProblem, leadStage } from "@/lib/leads";

const isTaken = (error) => error?.code === "23505" || /duplicate key/i.test(error?.message || "");
const clean = (value) => String(value ?? "").trim();

/** The fields a lead record keeps (never the value: that is its own record). */
function leadFields(form) {
  return {
    name: clean(form.name),
    company: clean(form.company),
    phone: clean(form.phone),
    whatsapp: clean(form.whatsapp),
    email: clean(form.email).toLowerCase(),
    service: clean(form.service),
    source: form.source || "other",
    owner_id: form.owner_id || "",
    helper_ids: Array.isArray(form.helper_ids) ? form.helper_ids.filter((id) => id && id !== form.owner_id) : [],
    next_follow_up: form.next_follow_up || "",
    notes: clean(form.notes),
    stage: leadStage(form),
    lost_reason: leadStage(form) === "lost" ? clean(form.lost_reason) : "",
  };
}

/** When a lead's stage changes to won or lost it is closed that day; reopening clears it. */
function closedPatch(stage, previous) {
  if (!["won", "lost"].includes(stage)) return { closed_on: "" };
  return previous?.stage === stage && previous?.closed_on ? {} : { closed_on: todayISO() };
}

/**
 * Save a lead and, for people who may, its value.
 * `value` is { amount, currency } or null; it is saved only when `canEditValue`.
 */
export async function saveLead(form, { existing = null, value = null, canEditValue = false } = {}) {
  const fields = leadFields(form);
  const problem = leadProblem(fields);
  if (problem) throw new Error(problem);
  const patch = { ...fields, ...closedPatch(fields.stage, existing) };
  const lead = existing?.id ? await db.entities.Lead.update(existing.id, patch, { base: existing }) : await db.entities.Lead.create(patch);
  if (canEditValue && value) await saveLeadValue(lead, value);
  return lead;
}

/** The value has the lead's id; the database sets its owner from the lead. */
export async function saveLeadValue(lead, { amount, currency }) {
  const data = { lead_id: lead.id, owner_id: lead.owner_id, amount: amount === "" || amount == null ? null : Number(amount), currency };
  if (data.amount != null && (!Number.isFinite(data.amount) || data.amount < 0)) throw new Error("Enter an expected value of 0 or more.");
  const current = await db.entities.LeadValue.get(lead.id).catch(() => null);
  if (current) return db.entities.LeadValue.update(lead.id, data);
  try {
    return await db.entities.LeadValue.create({ id: lead.id, ...data });
  } catch (error) {
    if (isTaken(error)) return db.entities.LeadValue.update(lead.id, data);
    throw error;
  }
}

/** Move a lead to a stage. Lost needs a reason. The database logs the change. */
export async function setLeadStage(lead, stage, { lostReason = "" } = {}) {
  if (stage === "lost" && !clean(lostReason)) throw new Error("Give a reason when a lead is lost.");
  return db.entities.Lead.update(lead.id, {
    stage,
    lost_reason: stage === "lost" ? clean(lostReason) : "",
    ...closedPatch(stage, lead),
  });
}

/** Log a call, meeting, message or note. Optionally set the next follow-up. */
export async function logLeadActivity(lead, { type, note, date, nextFollowUp }, { userId }) {
  if (!clean(note) && type === "note") throw new Error("Write the note first.");
  const activity = await db.entities.LeadActivity.create({
    lead_id: lead.id,
    type,
    note: clean(note),
    at: date ? `${date}T12:00:00` : new Date().toISOString(),
    by: userId,
  });
  if (nextFollowUp !== undefined && nextFollowUp !== lead.next_follow_up) {
    await db.entities.Lead.update(lead.id, { next_follow_up: nextFollowUp || "" });
  }
  return activity;
}

/**
 * Turn a won lead into a client, once. The client's id is fixed by the lead, so a
 * double click or a second tab finds it already made. Or link an existing client.
 * Proposals made from the lead get the client too. Admins only (database rule).
 * @returns {{ client, created: boolean }}
 */
export async function createClientFromLead(lead, { value = null, linkClientId = "" } = {}) {
  if (leadStage(lead) !== "won") throw new Error("Mark the lead as won first.");
  let client;
  let created = false;
  if (linkClientId) {
    client = await db.entities.Client.get(linkClientId);
    if (!client) throw new Error("That client no longer exists.");
  } else {
    try {
      client = await db.entities.Client.create(clientFromLead(lead, value));
      created = true;
    } catch (error) {
      if (!isTaken(error)) throw error;
      client = await db.entities.Client.get(leadClientId(lead));
    }
  }
  await db.entities.Lead.update(lead.id, { client_id: client.id });
  const proposals = await db.entities.Proposal.filter({ lead_id: lead.id }).catch(() => []);
  for (const proposal of proposals) {
    if (!proposal.client_id) await db.entities.Proposal.update(proposal.id, { client_id: client.id });
  }
  return { client, created };
}

/** Admins delete a lead with its value and history. */
export async function deleteLead(lead) {
  const activity = await db.entities.LeadActivity.filter({ lead_id: lead.id }).catch(() => []);
  await db.entities.Lead.delete(lead.id);
  await db.entities.LeadValue.delete(lead.id).catch(() => {});
  for (const item of activity) await db.entities.LeadActivity.delete(item.id).catch(() => {});
}
