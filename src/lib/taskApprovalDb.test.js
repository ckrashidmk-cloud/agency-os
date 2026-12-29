// Task approval on a real Postgres with every migration applied
// (20270119000000_task_approval.sql and all before it).
import { describe, it, expect, beforeAll } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { migratedDatabase, addPeople, as, attempt } from "@/test/pgDatabase";

let db;
let ids;

const saveTask = (id, payload, by) => attempt(db,
  "insert into public.agency_records (entity, record_id, payload, created_by) values ('Task', $1, $2, $3)",
  [id, { id, ...payload }, by]);
const change = (id, patch) => attempt(db,
  "update public.agency_records set payload = payload || $2::jsonb where entity = 'Task' and record_id = $1 returning payload",
  [id, patch]);
const task = async (id) => {
  await as(db, null);
  return (await db.query("select payload from public.agency_records where entity = 'Task' and record_id = $1", [id])).rows[0]?.payload;
};
const history = async (id) => {
  await as(db, null);
  return (await db.query("select actor_id, actor_role, from_status, to_status, note from public.task_stage_events where task_id = $1 order by id", [id])).rows;
};
/** A task set up by a server job: assigned to the assignee, reviewed by someone outside their team. */
const makeTask = async (id, extra = {}) => {
  await as(db, null);
  const result = await saveTask(id, { title: "Poster", description: "Original", deadline: "2030-01-31", status: "in_progress", assigned_to: ids.assignee, reviewer_id: ids.reviewer, ...extra }, null);
  expect(result.error).toBeUndefined();
};

beforeAll(async () => {
  db = await migratedDatabase();
  ids = await addPeople(db, {
    admin: { role: "admin" },
    manager: { role: "user" },
    assignee: { role: "user", manager: "manager" },
    reviewer: { role: "user" },
    other: { role: "user" },
    customer: { role: "customer" },
  });
}, 120000);

describe("1. the Reviewer can work", () => {
  it("the assignee saves their task when its reviewer, from outside their team, is set and not changed", async () => {
    await makeTask("r1-a");
    await as(db, ids.assignee);
    const saved = await change("r1-a", { title: "Poster v2" });
    expect(saved.error).toBeUndefined();
    expect(saved.affected).toBe(1);
    // Still not: making someone outside the team the reviewer.
    expect((await change("r1-a", { reviewer_id: ids.other })).code).toBe("42501");
  });

  it("the Reviewer approves, sends back and reopens", async () => {
    await makeTask("r1-b", { status: "review" });
    await as(db, ids.reviewer);
    const back = await change("r1-b", { status: "in_progress", stage_note: "Logo too small" });
    expect(back.affected).toBe(1);
    expect(back.rows[0].payload).toMatchObject({ status: "in_progress", review_note: "Logo too small", review_note_by: ids.reviewer });
    await as(db, ids.assignee);
    expect((await change("r1-b", { status: "review" })).affected).toBe(1);
    await as(db, ids.reviewer);
    // The fields the app sends with a move.
    const approved = await change("r1-b", { status: "done", activity_json: "[]", updated_date: "2026-12-29T10:00:00Z", completed_at: "2026-12-29T10:00:00Z" });
    expect(approved.affected).toBe(1);
    expect(approved.rows[0].payload.review_note).toBeUndefined();
    expect((await change("r1-b", { status: "in_progress" })).affected).toBe(1);
  });

  it("the Reviewer can change nothing else on the task", async () => {
    await makeTask("r1-c", { status: "review" });
    await as(db, ids.reviewer);
    for (const [field, value] of [["title", "x"], ["description", "x"], ["deadline", "2031-01-01"], ["start_date", "2031-01-01"], ["client_id", "test-client"], ["assigned_to", ids.other], ["reviewer_id", ids.other]]) {
      const alone = await change("r1-c", { [field]: value });
      const withApproval = await change("r1-c", { status: "done", [field]: value });
      expect(alone.affected ?? 0, field).toBe(0);
      expect(withApproval.affected ?? 0, field).toBe(0);
      expect(alone.error || withApproval.error, field).toBeTruthy();
    }
    expect((await task("r1-c"))).toMatchObject({ status: "review", title: "Poster", description: "Original", assigned_to: ids.assignee, reviewer_id: ids.reviewer });
    // Moving a task that is not in Review or Done is the assignee's job.
    await makeTask("r1-d", { status: "todo" });
    await as(db, ids.reviewer);
    expect((await change("r1-d", { status: "in_progress" })).code).toBe("42501");
  });

  it("someone with no say changes 0 rows, which the app reports as not saved", async () => {
    await makeTask("r1-e", { status: "review" });
    await as(db, ids.other);
    const result = await change("r1-e", { status: "done" });
    expect(result.error).toBeUndefined();
    expect(result.affected).toBe(0);
  });
});

describe("2. no approving a task you worked on", () => {
  it("a manager cannot hand their own task to a junior, send it to Review and approve it", async () => {
    await as(db, ids.manager);
    expect((await saveTask("r2-a", { title: "Manager own", status: "in_progress", assigned_to: ids.manager }, ids.manager)).error).toBeUndefined();
    expect((await change("r2-a", { assigned_to: ids.assignee })).affected).toBe(1);
    expect((await change("r2-a", { status: "review" })).affected).toBe(1);
    const approve = await change("r2-a", { status: "done" });
    expect(approve.code).toBe("42501");
    expect(approve.error).toMatch(/You worked on this task/);
    await as(db, ids.admin);
    expect((await change("r2-a", { status: "done" })).affected).toBe(1);
  });

  it("a manager who sent the junior's task to Review cannot approve it", async () => {
    await makeTask("r2-b", { reviewer_id: "" });
    await as(db, ids.manager);
    expect((await change("r2-b", { status: "review" })).affected).toBe(1);
    expect((await change("r2-b", { status: "done" })).error).toMatch(/You worked on this task/);
  });

  it("a reviewer with time entries on the task cannot approve it; another approver can", async () => {
    await makeTask("r2-c", { status: "review" });
    await as(db, null);
    await db.query("insert into public.agency_records (entity, record_id, payload) values ('TimeLog', 'r2-c-time', $1)", [
      { id: "r2-c-time", task_id: "r2-c", user_id: ids.reviewer, start_time: "2026-12-01T09:00:00Z", end_time: "2026-12-01T10:00:00Z", duration_minutes: 60 },
    ]);
    await as(db, ids.reviewer);
    expect((await change("r2-c", { status: "done" })).error).toMatch(/You worked on this task/);
    await as(db, ids.manager);
    expect((await change("r2-c", { status: "done" })).affected).toBe(1);
  });
});

describe("3. only known statuses", () => {
  it("refuses other spellings and values for new tasks and changed statuses, admins included", async () => {
    await as(db, ids.assignee);
    for (const status of ["Done", "completed", "finished", " done"]) {
      expect((await saveTask(`r3-new-${status.trim()}`, { title: "x", status, assigned_to: ids.assignee }, ids.assignee)).code, status).toBe("22023");
    }
    await makeTask("r3-a");
    await as(db, ids.assignee);
    for (const status of ["Done", "completed", "", "REVIEW"]) expect((await change("r3-a", { status })).code, status).toBe("22023");
    await as(db, ids.admin);
    expect((await change("r3-a", { status: "Done" })).code).toBe("22023");
    for (const status of ["todo", "in_progress", "blocked", "review"]) expect((await change("r3-a", { status })).affected, status).toBe(1);
  });

  it("a new task with no status starts as To Do", async () => {
    await as(db, ids.assignee);
    expect((await saveTask("r3-b", { title: "No status", assigned_to: ids.assignee }, ids.assignee)).error).toBeUndefined();
    expect((await task("r3-b")).status).toBe("todo");
  });

  it("leaves old tasks with old statuses as they are", async () => {
    await as(db, null);
    await db.exec("set session_replication_role = replica");
    await saveTask("r3-c", { title: "Old", status: "completed", assigned_to: ids.assignee }, null);
    await db.exec("set session_replication_role = origin");
    await as(db, ids.assignee);
    expect((await change("r3-c", { title: "Old, renamed" })).affected).toBe(1);
    expect(await task("r3-c")).toMatchObject({ title: "Old, renamed", status: "completed" });
  });
});

describe("4. only the send-back step writes the reason", () => {
  it("the assignee cannot set, change or clear review_note, review_note_by or review_note_at", async () => {
    await makeTask("r4-a", { status: "review" });
    await as(db, ids.assignee);
    expect((await change("r4-a", { review_note: "Fine" })).code).toBe("42501");
    await as(db, ids.reviewer);
    await change("r4-a", { status: "in_progress", stage_note: "Fix the logo" });
    await as(db, ids.assignee);
    expect((await change("r4-a", { review_note: "Fine" })).code).toBe("42501");
    expect((await change("r4-a", { review_note_by: ids.assignee })).code).toBe("42501");
    expect((await change("r4-a", { review_note_at: "2020-01-01T00:00:00Z" })).code).toBe("42501");
    expect((await attempt(db, "update public.agency_records set payload = payload - 'review_note' where entity = 'Task' and record_id = 'r4-a'")).code).toBe("42501");
    expect((await task("r4-a")).review_note).toBe("Fix the logo");
  });

  it("nobody writes it by hand, admins included, and no new task starts with one", async () => {
    await makeTask("r4-b");
    await as(db, ids.admin);
    expect((await change("r4-b", { review_note: "By hand" })).code).toBe("42501");
    expect((await saveTask("r4-c", { title: "x", status: "todo", review_note: "Seeded" }, ids.admin)).code).toBe("42501");
  });
});

describe("5. history only for saves that happened", () => {
  it("an insert skipped by on conflict do nothing adds no history", async () => {
    await makeTask("r5-a");
    const before = (await history("r5-a")).length;
    await as(db, ids.admin);
    const result = await attempt(db,
      "insert into public.agency_records (entity, record_id, payload, created_by) values ('Task', 'r5-a', '{\"title\":\"Again\",\"status\":\"review\"}', $1) on conflict (entity, record_id) do nothing",
      [ids.admin]);
    expect(result.affected).toBe(0);
    expect(await history("r5-a")).toHaveLength(before);
  });

  it("a refused save adds no history, and a saved one records the change as saved", async () => {
    await makeTask("r5-b");
    await as(db, ids.assignee);
    expect((await change("r5-b", { status: "done" })).error).toBeTruthy();
    expect((await change("r5-b", { status: "review" })).affected).toBe(1);
    expect(await history("r5-b")).toEqual([
      { actor_id: null, actor_role: "system", from_status: null, to_status: "in_progress", note: "" },
      { actor_id: ids.assignee, actor_role: "assignee", from_status: "in_progress", to_status: "review", note: "" },
    ]);
  });

  it("history cannot be written or changed by anyone through the API", async () => {
    await as(db, ids.admin);
    expect((await attempt(db, "insert into public.task_stage_events (task_id, actor_role, to_status) values ('r5-b', 'admin', 'done')")).error).toMatch(/permission denied/);
    expect((await attempt(db, "insert into public.task_assignment_history (task_id, user_id) values ('r5-b', $1)", [ids.admin])).error).toMatch(/permission denied/);
    await as(db, null);
    expect((await attempt(db, "delete from public.task_stage_events where task_id = 'r5-b'")).error).toMatch(/cannot be changed/);
  });
});

describe("the manual check file", () => {
  it("says PASS on every line when run with real people", async () => {
    let sql = readFileSync(resolve(__dirname, "../../supabase/tests/task_approval_access.sql"), "utf8");
    const people = { admin_id: "admin", assignee_id: "assignee", manager_id: "manager", reviewer_id: "reviewer", other_id: "other", cust_id: "customer" };
    for (const [variable, key] of Object.entries(people)) {
      sql = sql.replace(new RegExp(`(${variable}\\s+uuid := ')0{8}-0{4}-0{4}-0{4}-0{12}'`), `$1${ids[key]}'`);
    }
    expect(sql).not.toMatch(/'0{8}-0{4}-0{4}-0{4}-0{12}'/);
    await as(db, null);
    const lines = [];
    await db.exec(sql, { onNotice: (notice) => lines.push(notice.message) });
    expect(lines.length).toBeGreaterThanOrEqual(45);
    expect(lines.filter((line) => !line.startsWith("PASS"))).toEqual([]);
    // It rolls back: nothing it made is kept.
    expect(await task("check-approval-1")).toBeUndefined();
  });
});
