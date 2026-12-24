import { addDaysISO, currencyCode, isBeforeToday, todayISO } from "@/lib/format";

export const LEADS_MIGRATION = "20270112000000_leads.sql";

export const STAGES = [
  { id: "new", label: "New" },
  { id: "contacted", label: "Contacted" },
  { id: "meeting", label: "Meeting" },
  { id: "proposal_sent", label: "Proposal sent" },
  { id: "won", label: "Won" },
  { id: "lost", label: "Lost" },
];
export const stageLabel = (id) => STAGES.find((stage) => stage.id === id)?.label || "New";
export const OPEN_STAGES = ["new", "contacted", "meeting", "proposal_sent"];
export const LEAD_CURRENCIES = ["INR", "AED", "USD", "EUR", "GBP"];

export const SOURCES = [
  { id: "referral", label: "Referral" },
  { id: "instagram", label: "Instagram" },
  { id: "google", label: "Google" },
  { id: "website", label: "Website" },
  { id: "walk_in", label: "Walk-in" },
  { id: "uae", label: "UAE" },
  { id: "other", label: "Other" },
];
export const sourceLabel = (id) => SOURCES.find((source) => source.id === id)?.label || "Other";

/** Activity people log by hand. "created" and "stage" are written by the database. */
export const ACTIVITY_TYPES = [
  { id: "call", label: "Call" },
  { id: "meeting", label: "Meeting" },
  { id: "whatsapp", label: "WhatsApp" },
  { id: "email", label: "Email" },
  { id: "note", label: "Note" },
];
export const activityLabel = (activity) => {
  if (activity.type === "created") return "Lead added";
  if (activity.type === "stage") return `Moved from ${stageLabel(activity.from_stage)} to ${stageLabel(activity.to_stage)}`;
  return ACTIVITY_TYPES.find((type) => type.id === activity.type)?.label || "Note";
};

export const leadStage = (lead) => (STAGES.some((stage) => stage.id === lead?.stage) ? lead.stage : "new");
export const isOpenLead = (lead) => OPEN_STAGES.includes(leadStage(lead));
export const leadName = (lead) => lead?.name || lead?.company || "Unnamed lead";

/** The fixed id of the client a lead becomes: a second click or tab finds it already made. */
export const leadClientId = (lead) => `client-from-lead-${lead.id}`;

/** Can this person see the expected value? Admins, and the lead's owner. Helpers never. */
export const canSeeValue = (lead, { isAdmin, userId }) => Boolean(isAdmin || (lead?.owner_id && lead.owner_id === userId));

/**
 * Follow-ups due today or earlier on open leads.
 * Admins see all; staff see those they own or help on (the database shows them only those anyway).
 * @returns {{ today: object[], overdue: object[] }}
 */
export function followUpsDue(leads = [], { today = todayISO(), userId, isAdmin = false, onlyMine = false } = {}) {
  const mine = (lead) => lead.owner_id === userId || (Array.isArray(lead.helper_ids) && lead.helper_ids.includes(userId));
  const due = leads.filter((lead) => isOpenLead(lead) && lead.next_follow_up && (!(onlyMine || !isAdmin) || mine(lead)));
  const byDate = (a, b) => String(a.next_follow_up).localeCompare(String(b.next_follow_up));
  return {
    today: due.filter((lead) => lead.next_follow_up === today).sort(byDate),
    overdue: due.filter((lead) => isBeforeToday(lead.next_follow_up, today)).sort(byDate),
  };
}

/** Won leads an admin has not turned into a client yet. */
export const wonWithoutClient = (leads = []) => leads.filter((lead) => leadStage(lead) === "won" && !lead.client_id);

const digits = (value) => String(value || "").replace(/\D/g, "");
/**
 * The last 9 digits, so a number matches with or without its country code or a
 * leading 0: +91 98470 12345 and 9847012345; +971 50 123 4567 and 050 123 4567.
 */
export const phoneKey = (value) => {
  const only = digits(value);
  return only.length >= 7 ? only.slice(-9) : "";
};
export const emailKey = (value) => String(value || "").trim().toLowerCase();

/**
 * Clients that already have this lead's phone, WhatsApp or email.
 * @returns {{ client, matches: string[] }[]}
 */
export function duplicateClients(lead, clients = []) {
  const phones = new Set([phoneKey(lead.phone), phoneKey(lead.whatsapp)].filter(Boolean));
  const email = emailKey(lead.email);
  return clients.map((client) => {
    const matches = [];
    if ([client.phone, client.whatsapp_number].map(phoneKey).some((key) => key && phones.has(key))) matches.push("phone");
    if (email && emailKey(client.email) === email) matches.push("email");
    return { client, matches };
  }).filter((row) => row.matches.length);
}

/** The client a won lead becomes, with its details copied. */
export function clientFromLead(lead, value) {
  return {
    id: leadClientId(lead),
    company_name: lead.company || lead.name || "New client",
    contact_person: lead.company ? lead.name || "" : "",
    phone: lead.phone || "",
    whatsapp_number: lead.whatsapp || "",
    email: lead.email || "",
    status: "active",
    currency: value?.currency && value.currency !== currencyCode() ? value.currency : null,
    notes: [lead.service ? `Service: ${lead.service}` : "", `From lead (${sourceLabel(lead.source)}).`].filter(Boolean).join("\n"),
    lead_id: lead.id,
  };
}

/** A new lead from the quick add form. */
export function quickLead({ name, phone, service, next_follow_up }, { userId, today = todayISO() }) {
  return {
    name: String(name || "").trim(),
    phone: String(phone || "").trim(),
    service: String(service || "").trim(),
    next_follow_up: next_follow_up || addDaysISO(today, 1),
    source: "other",
    stage: "new",
    owner_id: userId,
    helper_ids: [],
  };
}

/** What is wrong with a lead before saving, or "". */
export function leadProblem(lead) {
  if (!String(lead.name || "").trim() && !String(lead.company || "").trim()) return "Enter a name or company.";
  if (lead.phone && !phoneKey(lead.phone)) return "Enter a phone number with at least 7 digits.";
  if (lead.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(lead.email).trim())) return "Enter a valid email address.";
  if (leadStage(lead) === "lost" && !String(lead.lost_reason || "").trim()) return "Give a reason when a lead is lost.";
  if (!lead.owner_id) return "Choose an owner.";
  return "";
}

// --- Report -----------------------------------------------------------------------

const inRange = (date, range) => Boolean(date) && String(date).slice(0, 10) >= range.from && String(date).slice(0, 10) <= range.to;
const round2 = (value) => Math.round((Number(value) || 0) * 100) / 100;

/** When a lead was won or lost: the day its stage was last set, kept on the lead. */
export const closedOn = (lead) => (["won", "lost"].includes(leadStage(lead)) ? lead.closed_on || "" : "");

/**
 * Leads by source for a period: added in it, and won and lost in it.
 * Win rate = won / (won + lost). Value won counts leads won in the period whose
 * value is in the workspace currency; others are listed apart, with their currency.
 */
export function leadsBySource(leads = [], values = [], range, { currency = currencyCode() } = {}) {
  const valueOf = new Map(values.map((value) => [value.lead_id || value.id, value]));
  const rows = SOURCES.map(({ id, label }) => {
    const ofSource = leads.filter((lead) => (lead.source || "other") === id);
    const added = ofSource.filter((lead) => inRange(lead.created_date, range));
    const won = ofSource.filter((lead) => leadStage(lead) === "won" && inRange(closedOn(lead), range));
    const lost = ofSource.filter((lead) => leadStage(lead) === "lost" && inRange(closedOn(lead), range));
    const counted = won.filter((lead) => (valueOf.get(lead.id)?.currency || currency) === currency);
    const valueWon = round2(counted.reduce((sum, lead) => sum + (Number(valueOf.get(lead.id)?.amount) || 0), 0));
    const other = won.filter((lead) => valueOf.get(lead.id) && (valueOf.get(lead.id).currency || currency) !== currency);
    return {
      source: id, label, added, won, lost, valueWon, other,
      winRate: won.length + lost.length ? Math.round((won.length / (won.length + lost.length)) * 1000) / 10 : null,
    };
  }).filter((row) => row.added.length || row.won.length || row.lost.length);
  const all = (key) => rows.flatMap((row) => row[key]);
  const won = all("won").length;
  const lost = all("lost").length;
  return {
    rows,
    total: {
      added: all("added"), won: all("won"), lost: all("lost"), other: all("other"),
      valueWon: round2(rows.reduce((sum, row) => sum + row.valueWon, 0)),
      winRate: won + lost ? Math.round((won / (won + lost)) * 1000) / 10 : null,
    },
    valueOf,
  };
}
