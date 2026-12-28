// One client can be marked as "Our own company": work for the agency itself.
// New time on its tasks starts as non-billable, and its hours are left out of
// Unbilled hours. Old entries are never changed automatically.
import { taskClientId } from "@/lib/taskClient";

export const isOwnCompany = (client) => client?.is_own_company === true;

export const ownCompanyClient = (clients = []) => clients.find(isOwnCompany) || null;

/** The client of a task, from the task or its project. */
export const clientOfTask = (task, projectMap = {}) => (task ? taskClientId(task, projectMap) || "" : "");

/** Whether new time on this task starts as billable. */
export function startsBillable(taskId, { taskMap = {}, projectMap = {}, clientMap = {} } = {}) {
  const clientId = clientOfTask(taskMap[taskId], projectMap);
  return !isOwnCompany(clientMap[clientId]);
}

/** True for time on the own company's tasks. */
export function isOwnCompanyTime(log, { taskMap = {}, projectMap = {}, clientMap = {} } = {}) {
  return isOwnCompany(clientMap[clientOfTask(taskMap[log?.task_id], projectMap)]);
}
