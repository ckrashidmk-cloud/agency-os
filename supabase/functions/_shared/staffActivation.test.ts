import { describe, it, expect, beforeEach } from "vitest";
import { activateStaffAccount } from "./staffActivation";

type Row = Record<string, any>;

// Minimal in-memory stand-in for the Supabase admin client calls activateStaffAccount makes.
function fakeClient(tables: Record<string, Row[]>, authUsers: Record<string, Row>) {
  const authUpdates: Array<{ id: string; attrs: Row }> = [];
  const query = (table: string) => {
    const filters: Array<(row: Row) => boolean> = [];
    let pendingUpdate: Row | null = null;
    let orderBy: { column: string; ascending: boolean } | null = null;
    const rows = () => {
      let result = (tables[table] ||= []).filter((row) => filters.every((f) => f(row)));
      if (orderBy) {
        const { column, ascending } = orderBy;
        result = [...result].sort((a, b) => (a[column] < b[column] ? -1 : 1) * (ascending ? 1 : -1));
      }
      return result;
    };
    const builder: any = {
      select: () => builder,
      eq: (column: string, value: unknown) => { filters.push((row) => row[column] === value); return pendingUpdate ? run() : builder; },
      in: (column: string, values: unknown[]) => { filters.push((row) => values.includes(row[column])); return builder; },
      order: (column: string, { ascending }: { ascending: boolean }) => { orderBy = { column, ascending }; return Promise.resolve({ data: rows(), error: null }); },
      maybeSingle: async () => ({ data: rows()[0] || null, error: null }),
      update: (values: Row) => { pendingUpdate = values; return builder; },
      upsert: async (row: Row) => {
        const list = (tables[table] ||= []);
        const index = list.findIndex((item) => item.entity === row.entity && item.record_id === row.record_id);
        if (index >= 0) list[index] = row; else list.push(row);
        return { error: null };
      },
      insert: async (row: Row) => { (tables[table] ||= []).push(row); return { error: null }; },
    };
    const run = async () => {
      rows().forEach((row) => Object.assign(row, pendingUpdate));
      return { error: null };
    };
    return builder;
  };
  return {
    tables,
    authUpdates,
    from: query,
    auth: {
      admin: {
        getUserById: async (id: string) => ({ data: { user: authUsers[id] || null }, error: null }),
        updateUserById: async (id: string, attrs: Row) => { authUpdates.push({ id, attrs }); return { error: null }; },
      },
    },
  };
}

const ADMIN = "admin-1";
const TARGET = "user-1";

describe("activateStaffAccount", () => {
  let client: ReturnType<typeof fakeClient>;

  beforeEach(() => {
    client = fakeClient({
      agency_profiles: [{ id: TARGET, email: "Asha@Example.com", role: "user", status: "pending", department: null, full_name: "Asha" }],
      staff_invitations: [
        { id: "inv-old", email: "asha@example.com", role: "user", department: "Ops", status: "expired", auth_user_id: TARGET, created_at: "2026-11-01" },
        { id: "inv-new", email: "asha@example.com", role: "admin", department: "Design", status: "expired", auth_user_id: TARGET, created_at: "2026-12-01" },
      ],
      agency_records: [{ entity: "User", record_id: TARGET, payload: { id: TARGET, phone: "123", invitation_status: "pending", status: "pending" } }],
      auth_security_audit: [],
    }, {
      [TARGET]: { id: TARGET, email_confirmed_at: "2026-12-02T00:00:00Z", app_metadata: { provider: "email" } },
    });
  });

  it("activates the profile and directory record with the invited role and department", async () => {
    const result = await activateStaffAccount(client, { targetUserId: TARGET, actorId: ADMIN });
    expect(result.status).toBe(200);

    expect(client.tables.agency_profiles[0]).toMatchObject({ status: "active", role: "admin", department: "Design" });
    expect(client.tables.agency_records[0].payload).toMatchObject({
      phone: "123", status: "active", employment_status: "active", invitation_status: "accepted", role: "admin", department: "Design",
    });
    expect(client.tables.staff_invitations.find((i) => i.id === "inv-new")?.status).toBe("accepted");
    expect(client.tables.staff_invitations.find((i) => i.id === "inv-old")?.status).toBe("expired");
    expect(client.authUpdates[0].attrs.app_metadata).toEqual({ provider: "email", agency_role: "admin" });
    expect(client.tables.auth_security_audit).toEqual([expect.objectContaining({
      actor_id: ADMIN, target_user_id: TARGET, action: "staff_account_activated",
      details: expect.objectContaining({ invitation_id: "inv-new", role: "admin", department: "Design" }),
    })]);
  });

  it("refuses accounts whose email is not verified", async () => {
    client.auth.admin.getUserById = async () => ({ data: { user: { id: TARGET, email_confirmed_at: null } }, error: null });
    const result = await activateStaffAccount(client, { targetUserId: TARGET, actorId: ADMIN });
    expect(result.status).toBe(409);
    expect(client.tables.agency_profiles[0].status).toBe("pending");
  });

  it("refuses accounts that are already active or were deactivated", async () => {
    client.tables.agency_profiles[0].status = "active";
    expect((await activateStaffAccount(client, { targetUserId: TARGET, actorId: ADMIN })).status).toBe(409);
    client.tables.agency_profiles[0].status = "inactive";
    const result = await activateStaffAccount(client, { targetUserId: TARGET, actorId: ADMIN });
    expect(result.status).toBe(409);
    expect(result.body.error).toMatch(/Mark active/);
  });

  it("refuses activating yourself and unknown accounts", async () => {
    expect((await activateStaffAccount(client, { targetUserId: ADMIN, actorId: ADMIN })).status).toBe(400);
    expect((await activateStaffAccount(client, { targetUserId: "nobody", actorId: ADMIN })).status).toBe(404);
  });

  it("keeps the profile's role and department when no invitation is left", async () => {
    client.tables.staff_invitations = [];
    client.tables.agency_profiles[0].department = "Sales";
    const result = await activateStaffAccount(client, { targetUserId: TARGET, actorId: ADMIN });
    expect(result.status).toBe(200);
    expect(client.tables.agency_profiles[0]).toMatchObject({ status: "active", role: "user", department: "Sales" });
    expect(result.body.invitation_id).toBeNull();
  });
});
