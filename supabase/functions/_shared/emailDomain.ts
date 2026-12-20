type ResendDomain = Record<string, unknown>;

function normalize(value: unknown) {
  return String(value ?? "").trim().toLowerCase();
}

function isSameOrRelatedDomain(a: string, b: string) {
  return Boolean(a && b) && (a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`));
}

/**
 * Finds the Resend domain that covers a sender domain: the domain itself, its parent, or its subdomain.
 * A verified domain wins over an unverified one, and an exact match wins over a related one.
 */
export function matchSenderDomain(domains: ResendDomain[], senderDomain: string) {
  const target = normalize(senderDomain);
  const related = domains.filter((domain) => isSameOrRelatedDomain(normalize(domain.name), target));
  const verified = related.filter((domain) => normalize(domain.status) === "verified");
  const pickBest = (items: ResendDomain[]) => items.find((domain) => normalize(domain.name) === target) || items[0] || null;
  return { domain: pickBest(verified) || pickBest(related), verified: verified.length > 0 };
}
