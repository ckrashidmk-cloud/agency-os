// Records in agency_records that point at a client through payload.client_id.
// Deleting a client while any of these exist would leave them orphaned.
export const CLIENT_LINKED_ENTITIES = [
  { entity: "Project", label: "Projects" },
  { entity: "Task", label: "Tasks" },
  { entity: "SocialPost", label: "Content posts" },
  { entity: "MonthlyPlan", label: "Monthly plans" },
  { entity: "Campaign", label: "Campaigns" },
  { entity: "Invoice", label: "Invoices" },
  { entity: "Income", label: "Income entries" },
  { entity: "Proposal", label: "Proposals" },
  { entity: "ApprovalLog", label: "Approval history" },
  { entity: "JobRequest", label: "Customer job requests" },
  { entity: "JobDelivery", label: "Job deliveries" },
  { entity: "ClientProfileChangeRequest", label: "Profile change requests" },
];

/**
 * Count the records linked to a client.
 * Returns { links: [{ entity, label, count }], failed: [label] }.
 * `links` only lists entities with at least one record. `failed` lists entities
 * that could not be checked; treat those as "might be linked".
 */
export async function countClientLinks(db, clientId) {
  const results = await Promise.allSettled(
    CLIENT_LINKED_ENTITIES.map(({ entity }) => db.entities[entity].filter({ client_id: clientId })),
  );
  const links = [];
  const failed = [];
  results.forEach((result, index) => {
    const { entity, label } = CLIENT_LINKED_ENTITIES[index];
    if (result.status === "rejected") {
      failed.push(label);
      return;
    }
    const count = result.value?.items?.length || 0;
    if (count > 0) links.push({ entity, label, count });
  });
  return { links, failed };
}

/** A client can only be deleted when every linked list was checked and all are empty. */
export function canDeleteClient({ links, failed }) {
  return links.length === 0 && failed.length === 0;
}
