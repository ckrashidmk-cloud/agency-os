// Admin activation of a staff account whose email is verified but whose
// membership (agency_profiles.status) is still "pending", for example because
// the invitation expired before the person accepted it.
//
// Kept free of Deno-only imports so it can be unit-tested with a fake client.

type QueryResult<T> = { data: T | null; error: { message: string } | null };

// Only the parts of the Supabase client this module uses.
// deno-lint-ignore no-explicit-any
type AdminClient = any;

export type ActivationResult = { status: number; body: Record<string, unknown> };

export async function activateStaffAccount(
  adminClient: AdminClient,
  { targetUserId, actorId }: { targetUserId?: string; actorId: string },
): Promise<ActivationResult> {
  if (!targetUserId || targetUserId === actorId) {
    return { status: 400, body: { error: "Choose a different staff account to activate." } };
  }

  const { data: target, error: targetError }: QueryResult<{
    id: string; email: string; role: string; status: string; department: string | null; full_name: string | null;
  }> = await adminClient
    .from("agency_profiles")
    .select("id,email,role,status,department,full_name")
    .eq("id", targetUserId)
    .maybeSingle();
  if (targetError) return { status: 500, body: { error: "Could not load the staff account." } };
  if (!target) return { status: 404, body: { error: "Staff account not found." } };
  if (!["admin", "user"].includes(target.role)) {
    return { status: 409, body: { error: "Only staff accounts can be activated here." } };
  }
  if (target.status === "active") return { status: 409, body: { error: "This account is already active." } };
  if (target.status !== "pending") {
    return { status: 409, body: { error: "This account was deactivated. Use Mark active to restore it." } };
  }

  const { data: authData, error: authError } = await adminClient.auth.admin.getUserById(target.id);
  if (authError || !authData?.user) return { status: 502, body: { error: "Could not check the account's email verification." } };
  if (!authData.user.email_confirmed_at) {
    return { status: 409, body: { error: "This person has not verified their email yet. Resend their invitation instead." } };
  }

  // The newest unaccepted invitation (open or expired) supplies the invited role and department.
  const email = String(target.email || "").toLowerCase();
  const { data: invites, error: inviteError }: QueryResult<Array<{
    id: string; role: string; department: string | null; auth_user_id: string | null; email: string;
  }>> = await adminClient
    .from("staff_invitations")
    .select("id,role,department,auth_user_id,email,created_at")
    .in("status", ["pending", "sent", "expired"])
    .order("created_at", { ascending: false });
  if (inviteError) return { status: 500, body: { error: "Could not load the staff invitation." } };
  const invite = (invites || []).find((row) => row.auth_user_id === target.id || String(row.email || "").toLowerCase() === email) || null;

  const role = invite?.role || target.role;
  const department = invite ? invite.department : target.department;
  const now = new Date().toISOString();

  const { error: profileError } = await adminClient
    .from("agency_profiles")
    .update({ role, status: "active", department, updated_at: now })
    .eq("id", target.id);
  if (profileError) return { status: 500, body: { error: `Could not activate the account: ${profileError.message}` } };

  const { data: record } = await adminClient
    .from("agency_records")
    .select("payload")
    .eq("entity", "User")
    .eq("record_id", target.id)
    .maybeSingle();
  const { error: recordError } = await adminClient
    .from("agency_records")
    .upsert({
      entity: "User",
      record_id: target.id,
      payload: {
        ...(record?.payload || {}),
        id: target.id,
        email,
        full_name: record?.payload?.full_name || target.full_name || authData.user.user_metadata?.full_name || "",
        role,
        department,
        status: "active",
        employment_status: "active",
        invitation_status: "accepted",
      },
    });
  if (recordError) return { status: 500, body: { error: "The account was activated but its staff directory record could not be saved." } };

  if (invite) {
    const { error: acceptError } = await adminClient
      .from("staff_invitations")
      .update({ status: "accepted", auth_user_id: target.id, updated_at: now })
      .eq("id", invite.id);
    if (acceptError) return { status: 500, body: { error: "The account was activated but the invitation could not be marked accepted." } };
  }

  const { error: metadataError } = await adminClient.auth.admin.updateUserById(target.id, {
    app_metadata: { ...(authData.user.app_metadata || {}), agency_role: role },
    ban_duration: "none",
  });
  if (metadataError) return { status: 500, body: { error: "The account was activated; its sign-in permissions could not be refreshed." } };

  const { error: auditError } = await adminClient.from("auth_security_audit").insert({
    actor_id: actorId,
    target_user_id: target.id,
    action: "staff_account_activated",
    details: { invitation_id: invite?.id || null, role, department, email },
  });
  if (auditError) return { status: 500, body: { error: "The account was activated but the security audit entry could not be recorded." } };

  return { status: 200, body: { user_id: target.id, status: "active", role, department, invitation_id: invite?.id || null } };
}
