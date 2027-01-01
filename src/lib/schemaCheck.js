import { supabase } from "@/lib/supabaseClient";
import { withTimeout } from "@/lib/withTimeout";

/**
 * Database parts the app needs, by the migration file that creates them.
 * Every new migration must add its tables, columns, functions and triggers here
 * (see AGENTS.md). Item format: "table:name", "column:table.column",
 * "function:name", "trigger:name".
 */
export const REQUIRED_SCHEMA = {
  "20261015000000_independent_auth_and_data.sql": ["table:agency_profiles", "table:agency_records", "table:staff_invitations"],
  "20261016000000_auth_controls_and_verified_access.sql": ["table:auth_security_settings", "table:auth_security_audit"],
  "20261017000000_user_account_settings.sql": ["table:user_account_profiles", "function:is_username_available"],
  "20261017120000_email_configuration.sql": ["table:agency_email_settings"],
  "20261018000000_remote_staff_management.sql": [
    "table:agency_remote_work_profiles",
    "table:agency_remote_work_settings",
    "table:agency_staff_availability",
    "function:admin_save_remote_work_profile",
  ],
  "20261115000000_customer_portal_release_1.sql": [
    "table:agency_customer_invitations",
    "column:agency_profiles.client_record_id",
    "column:agency_profiles.customer_owner",
    "function:respond_to_customer_job_quote",
  ],
  "20261115100000_email_activity.sql": ["table:agency_email_activity"],
  "20261225000000_content_post_rules.sql": ["trigger:agency_records_enforce_social_post_approval_rules"],
  "20261226000000_lock_approved_posts.sql": ["trigger:agency_records_enforce_media_asset_post_lock"],
  "20261227000000_approval_log_task_media_rules.sql": [
    "trigger:agency_records_enforce_approval_log_rules",
    "trigger:agency_records_enforce_task_client_access",
  ],
  "20261228000000_client_project_staff_limits.sql": ["trigger:agency_records_enforce_client_project_staff_limits"],
  "20261228100000_portal_posts.sql": [
    "function:respond_to_portal_post",
    "trigger:agency_records_sync_portal_post",
    "trigger:agency_records_enforce_portal_post_read_only",
  ],
  "20261229000000_client_approved_changes.sql": [
    "trigger:agency_records_enforce_client_approved_media",
    "trigger:agency_records_reset_client_decision_on_resubmit",
  ],
  "20270101000000_project_currency.sql": [
    "function:default_currency_for_client",
  ],
  "20270102000000_proposal_numbers.sql": [
    "table:agency_number_sequences",
    "function:next_proposal_number",
  ],
  // Replaces next_proposal_number(). The check sees only that the function exists,
  // not which version it is, so it cannot tell whether this one was run.
  "20270103000000_proposal_number_padding.sql": [
    "function:next_proposal_number",
  ],
  "20270104000000_agency_private_settings.sql": [
    "table:agency_private_settings",
    "function:touch_agency_private_settings",
    "trigger:agency_private_settings_touch",
  ],
  "20270106000000_invoice_numbers.sql": [
    "function:next_invoice_number",
    "function:enforce_invoice_lock",
    "trigger:agency_records_enforce_invoice_lock",
  ],
  "20270107000000_invoice_payments.sql": [
    "function:invoice_payment_total",
    "function:enforce_invoice_payment",
    "trigger:agency_records_enforce_invoice_payment",
    "function:sync_invoice_paid_status",
    "function:sync_invoice_payment_status",
    "trigger:agency_records_sync_invoice_payment_status",
    "function:next_receipt_number",
  ],
  "20270109000000_recurring_and_service_rates.sql": [
    "function:enforce_recurring_invoice_period",
    "trigger:agency_records_enforce_recurring_period",
  ],
  "20270110000000_payroll.sql": [
    "function:enforce_user_pay_fields",
    "trigger:agency_records_enforce_user_pay_fields",
    "function:enforce_payslip_rules",
    "trigger:agency_records_enforce_payslip_rules",
    "function:prevent_deleting_issued_payslip",
    "trigger:agency_records_prevent_deleting_issued_payslip",
    "function:next_payslip_number",
  ],
  "20270111000000_private_files.sql": [
    "function:can_read_record",
    "function:agency_record_exists",
    "function:portal_media_visible",
    "function:private_file_entity",
    "function:admin_set_account_photo",
  ],
  "20270112000000_leads.sql": [
    "function:is_lead_member",
    "function:can_see_lead",
    "function:enforce_lead_rules",
    "trigger:agency_records_enforce_lead_rules",
    "function:log_lead_stage",
    "trigger:agency_records_log_lead_stage",
    "function:enforce_lead_value_owner",
    "trigger:agency_records_enforce_lead_value_owner",
    "function:sync_lead_value_owner",
    "trigger:agency_records_sync_lead_value_owner",
    "function:enforce_lead_activity_rules",
    "trigger:agency_records_enforce_lead_activity_rules",
  ],
  "20270113000000_request_links.sql": [
    "table:client_request_links",
    "table:request_link_sessions",
    "function:admin_request_link",
    "function:admin_new_request_link",
    "function:admin_set_request_link_enabled",
    "function:request_link_start",
    "function:request_link_finish",
  ],
  "20270114000000_recurring_expenses.sql": [
    "function:enforce_recurring_expense_rules",
    "trigger:agency_records_enforce_recurring_expense_rules",
  ],
  "20270115000000_posts_branding_invoiced_time.sql": [
    "function:social_post_ready",
    "function:portal_branding",
    "function:time_log_is_invoiced",
    "trigger:agency_records_enforce_time_log_invoice_rules",
    "trigger:agency_records_release_invoiced_time",
    "trigger:agency_records_touch_updated_at",
  ],
  "20270116000000_notifications.sql": [
    "table:notifications",
    "table:notification_settings",
    "function:notify_person",
    "function:agency_records_notify",
    "function:my_notifications",
    "function:open_notification",
    "trigger:agency_records_notify",
  ],
  "20270117000000_client_requests.sql": [
    "function:enforce_client_intake_admin_only",
    "function:request_task_id",
    "function:request_plan_used",
    "function:request_intake_after_save",
    "function:link_request_task",
    "function:add_request_comment",
    "function:client_portal_statuses",
    "function:record_quote_answer",
    "function:mark_request_delivered",
    "function:stamp_whatsapp_post_approval",
    "trigger:agency_records_request_intake",
    "trigger:agency_records_enforce_client_intake_admin_only",
    "trigger:agency_records_stamp_whatsapp_post_approval",
  ],
  // The unique index (one running timer each) is made in the same file; the check
  // sees the functions and the trigger.
  "20270118000000_one_timer_per_person.sql": [
    "function:enforce_time_log_timer_rules",
    "function:start_timer",
    "function:stop_timer",
    "function:switch_timer",
    "function:time_log_stop_overlaps",
    "trigger:agency_records_enforce_time_log_timer_rules",
  ],
  "20270119000000_task_approval.sql": [
    "table:task_stage_events",
    "table:task_assignment_history",
    "function:can_approve_task",
    "function:has_worked_on_task",
    "function:task_reviewer_unchanged",
    "function:enforce_task_stage_rules",
    "function:record_task_stage_change",
    "trigger:agency_records_enforce_task_stage_rules",
    "trigger:agency_records_record_task_stage_change",
    "trigger:task_stage_events_read_only",
  ],
  "20270120000000_backups.sql": [
    "table:backup_runs",
    "function:backup_start",
    "function:backup_page",
    "function:backup_file_page",
    "function:backup_counts",
    "function:backup_finish",
  ],
  "20270121000000_workspaces.sql": [
    "table:workspaces",
    "table:workspace_members",
    "table:platform_owners",
    "table:platform_audit",
    "function:workspace_one_id",
    "function:sync_workspace_one_member",
    "function:sync_workspace_one_members",
    "trigger:agency_profiles_sync_workspace_one",
    "function:is_workspace_member",
    "function:is_workspace_staff",
    "function:is_workspace_admin",
    "function:is_workspace_customer",
    "function:workspace_manager_of",
    "function:my_workspaces",
  ],
  // The 17 columns, the guard and the name follower. The guard triggers on all 17 tables
  // are made in the same statement as the columns, so the one on agency_records stands
  // for them all (the check has room for 200 items in all).
  "20270122000000_workspace_columns.sql": [
    "column:agency_records.workspace_id",
    "column:staff_invitations.workspace_id",
    "column:agency_customer_invitations.workspace_id",
    "column:agency_email_settings.workspace_id",
    "column:agency_private_settings.workspace_id",
    "column:auth_security_audit.workspace_id",
    "column:agency_remote_work_settings.workspace_id",
    "column:agency_remote_work_profiles.workspace_id",
    "column:agency_staff_availability.workspace_id",
    "column:agency_number_sequences.workspace_id",
    "column:agency_email_activity.workspace_id",
    "column:client_request_links.workspace_id",
    "column:request_link_sessions.workspace_id",
    "column:notifications.workspace_id",
    "column:notification_settings.workspace_id",
    "column:task_stage_events.workspace_id",
    "column:task_assignment_history.workspace_id",
    "function:workspace_row_guard",
    "function:sync_workspace_name",
    "trigger:agency_records_00_workspace_guard",
    "trigger:agency_records_sync_workspace_name",
  ],
  // 20270123000000_workspace_unique_rules.sql only replaces indexes, and
  // 20270124000000_workspace_keys.sql only keys, which this check does not look at;
  // supabase/test-copy/check.sql checks them on the test copy.
  "20270125000000_workspace_roles.sql": [
    "function:workspace_one_profile_matches",
    "function:protect_workspace_one",
    "trigger:workspaces_protect_workspace_one",
  ],
  // 20270126000000_policy_speed.sql only rewrites access rules (same logic, calls as
  // (select …)) and creates nothing; supabase/test-copy/check.sql line 32 checks it.
  // 20270127000000_table_rights.sql only changes rights and creates nothing;
  // supabase/test-copy/check.sql line 33 checks it.
  "20270128000000_workspace_rules.sql": [
    "function:my_workspace_ids",
    "function:my_staff_workspace_ids",
    "function:my_admin_workspace_ids",
    "function:my_customer_workspace_ids",
    "function:my_writable_workspace_ids",
    "function:my_joined_workspace_ids",
    "function:my_workspace_roles",
    "function:my_portal_clients",
    "function:my_owned_portal_clients",
    "function:my_admin_people_ids",
    "function:workspace_writable",
    "function:is_platform_owner",
  ],
};

/** The migration that adds agency_missing_schema itself. */
export const SCHEMA_CHECK_MIGRATION = "20261231000000_schema_check.sql";
export const MAX_SCHEMA_ITEMS = 200;
const CHECK_TIMEOUT_MS = 10000;

export function requiredSchemaItems(schema = REQUIRED_SCHEMA) {
  const items = [...new Set(Object.values(schema).flat())];
  if (items.length > MAX_SCHEMA_ITEMS) {
    throw new Error(`REQUIRED_SCHEMA lists ${items.length} items; the database check accepts at most ${MAX_SCHEMA_ITEMS}.`);
  }
  return items;
}

/** Migration file names (in REQUIRED_SCHEMA order) that create any of the missing items. */
export function migrationsForMissing(missing, schema = REQUIRED_SCHEMA) {
  const missingSet = new Set(missing);
  return Object.entries(schema)
    .filter(([, items]) => items.some((item) => missingSet.has(item)))
    .map(([migration]) => migration);
}

/**
 * Ask the database which required parts are missing.
 * @returns {Promise<{ status: "ok" } | { status: "missing", migrations: string[] } | { status: "unknown" }>}
 *   "unknown" means the check could not run (network, timeout, permission); the app shows nothing.
 */
export async function runSchemaCheck(client = supabase) {
  if (!client) return { status: "unknown" };
  try {
    const { data, error } = await withTimeout(
      client.rpc("agency_missing_schema", { expected: requiredSchemaItems() }),
      "The database check timed out.",
      CHECK_TIMEOUT_MS,
    );
    if (error) {
      if (error.code === "PGRST202") return { status: "missing", migrations: [SCHEMA_CHECK_MIGRATION] };
      console.warn("Database check could not run:", error.message || error);
      return { status: "unknown" };
    }
    const missing = Array.isArray(data) ? data : [];
    if (!missing.length) return { status: "ok" };
    const migrations = migrationsForMissing(missing);
    // An item the map does not know still means the database is behind.
    return { status: "missing", migrations: migrations.length ? migrations : missing };
  } catch (error) {
    console.warn("Database check could not run:", error?.message || error);
    return { status: "unknown" };
  }
}

// One check per signed-in user per browser session (page load).
const cache = new Map();

/** Cached runSchemaCheck; pass force to run it again ("Check again"). */
export function checkSchemaOnce(userId, { force = false, client = supabase } = {}) {
  if (force || !cache.has(userId)) cache.set(userId, runSchemaCheck(client));
  return cache.get(userId);
}

/**
 * Has this migration been run, going by a check result? null when the check
 * could not run. An item the map does not know counts as not run.
 */
export function migrationRan(result, migration) {
  if (result?.status === "ok") return true;
  if (result?.status !== "missing") return null;
  const migrations = result.migrations || [];
  return !migrations.includes(migration) && migrations.every((name) => String(name).endsWith(".sql"));
}

export function resetSchemaCheckCache() {
  cache.clear();
}
