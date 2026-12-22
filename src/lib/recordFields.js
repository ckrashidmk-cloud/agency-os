// Canonical field names for Proposal, Service and IncentiveTarget records
// (see supabase/legacy-models). Older forms used other names; these readers
// accept both so any record saved either way stays readable.

const firstDefined = (...values) => values.find((value) => value !== undefined && value !== null && value !== "");

/** Proposal: `value` (was `amount`) and `scope` (was `notes`). */
export function readProposal(proposal = {}) {
  return {
    ...proposal,
    value: firstDefined(proposal.value, proposal.amount),
    scope: firstDefined(proposal.scope, proposal.notes) ?? "",
  };
}

/** Service: `pricing_type` fixed|hourly (was `unit`) and `default_amount` (was `price`). */
export function readService(service = {}) {
  return {
    ...service,
    pricing_type: service.pricing_type || (service.unit === "hour" ? "hourly" : "fixed"),
    default_amount: firstDefined(service.default_amount, service.price),
  };
}

/** IncentiveTarget: `month` (was `period`) and `milestone_N_reward` (was `bonus_N`). */
export function readTarget(target = {}) {
  return {
    ...target,
    target_type: target.target_type || (target.user_id ? "user" : "company"),
    month: target.month || target.period || "",
    target_tasks: Number(firstDefined(target.target_tasks) ?? 0),
    target_revenue: Number(firstDefined(target.target_revenue) ?? 0),
    milestone_80_reward: Number(firstDefined(target.milestone_80_reward, target.bonus_80) ?? 0),
    milestone_100_reward: Number(firstDefined(target.milestone_100_reward, target.bonus_100) ?? 0),
    milestone_120_reward: Number(firstDefined(target.milestone_120_reward, target.bonus_120) ?? 0),
  };
}
