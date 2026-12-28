/**
 * Pages only administrators may open. Used by the sidebar (to hide them) and
 * by the router (to redirect staff who type the URL). The database enforces the
 * same rule for the records behind them; this only keeps staff off empty pages.
 */
export const ADMIN_ONLY_PATHS = ["/proposals", "/invoices", "/recurring-invoices", "/statements", "/financials", "/recurring-expenses", "/financial-reports", "/workflows", "/branding"];

export function isAdminOnlyPath(path) {
  return ADMIN_ONLY_PATHS.some((adminPath) => path === adminPath || path.startsWith(`${adminPath}/`));
}
