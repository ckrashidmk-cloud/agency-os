/**
 * An error with a plain message for the page, and the technical cause (service names,
 * deployment steps, database messages) kept for the admin-only Technical details.
 */
export function technicalError(message, technical) {
  const error = new Error(message);
  if (technical && technical !== message) error.technical = technical;
  return error;
}
