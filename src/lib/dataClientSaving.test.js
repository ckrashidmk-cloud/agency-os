// Reading past 1,000 rows, filters sent to the database, and saving only the
// fields that changed, without one person's save wiping another's.
import { beforeEach, describe, expect, it, vi } from "vitest";

/** A small stand-in for the agency_records table behind the Supabase query builder. */
const table = vi.hoisted(() => ({ rows: [], log: [], beforeWrite: null, clock: 0, refuse: false }));

vi.mock("@/lib/supabaseClient", () => {
  const query = () => {
    const state = { op: "select", filters: [], order: null, range: null, values: null };
    const run = () => {
      table.log.push({ ...state, filters: [...state.filters] });
      const field = (row, name) => {
        if (name === "entity" || name === "record_id" || name === "updated_at") return row[name];
        if (name.startsWith("payload->>")) {
          const value = row.payload[name.slice(10)];
          return value === undefined || value === null ? null : String(value);
        }
        return undefined;
      };
      let rows = table.rows.filter((row) => state.filters.every(([name, value]) => field(row, name) === value));
      if (state.op === "update") {
        if (table.beforeWrite) { const hook = table.beforeWrite; table.beforeWrite = null; hook(); rows = table.rows.filter((row) => state.filters.every(([name, value]) => field(row, name) === value)); }
        // Row-level security: a refused update changes no row and returns no error.
        if (table.refuse) rows = [];
        rows.forEach((row) => { row.payload = JSON.parse(JSON.stringify(state.values.payload)); row.updated_at = `t${++table.clock}`; });
        return { data: rows[0] ? { record_id: rows[0].record_id, payload: rows[0].payload } : null, error: null };
      }
      if (state.order) rows = [...rows].sort((a, b) => a.record_id.localeCompare(b.record_id));
      if (state.range) rows = rows.slice(state.range[0], state.range[1] + 1);
      return { data: rows.map((row) => ({ record_id: row.record_id, payload: JSON.parse(JSON.stringify(row.payload)), updated_at: row.updated_at })), error: null };
    };
    const builder = {
      select: () => builder,
      eq: (name, value) => { state.filters.push([name, value]); return builder; },
      order: (name) => { state.order = name; return builder; },
      range: (from, to) => { state.range = [from, to]; return builder; },
      update: (values) => { state.op = "update"; state.values = values; return builder; },
      insert: (values) => { state.op = "insert"; state.values = values; return builder; },
      single: async () => {
        if (state.op === "insert") {
          table.rows.push({ ...state.values, updated_at: `t${++table.clock}` });
          return { data: { record_id: state.values.record_id, payload: state.values.payload }, error: null };
        }
        return { data: run().data[0], error: null };
      },
      maybeSingle: async () => {
        const result = run();
        return { data: Array.isArray(result.data) ? result.data[0] || null : result.data, error: null };
      },
      then: (resolve, reject) => Promise.resolve(run()).then(resolve, reject),
    };
    return builder;
  };
  return { requireSupabase: () => ({ from: () => query() }) };
});

const { db, isChangedElsewhere } = await import("./dataClient");

const put = (entity, id, payload) => table.rows.push({ entity, record_id: id, payload: { ...payload, id }, updated_at: `t${++table.clock}` });
const stored = (id) => table.rows.find((row) => row.record_id === id).payload;
const writes = () => table.log.filter((entry) => entry.op === "update");

beforeEach(() => {
  table.rows = [];
  table.log = [];
  table.beforeWrite = null;
  table.clock = 0;
  table.refuse = false;
});

describe("reading records", () => {
  it("pages past 1,000 rows in a fixed order, so none is missed or repeated", async () => {
    // Stored out of order, as a database may return them without an order.
    for (let n = 2500; n >= 1; n -= 1) put("Expense", `e${String(n).padStart(5, "0")}`, { amount: n });
    const rows = await db.entities.Expense.list();
    expect(rows).toHaveLength(2500);
    expect(new Set(rows.map((row) => row.id)).size).toBe(2500);
    const pages = table.log.filter((entry) => entry.op === "select");
    expect(pages).toHaveLength(3);
    pages.forEach((page) => expect(page.order).toBe("record_id"));
    expect(pages.map((page) => page.range)).toEqual([[0, 999], [1000, 1999], [2000, 2999]]);
  });

  it("sends plain text and yes/no filters to the database, and still checks every row", async () => {
    put("Task", "t1", { project_id: "p1", is_billable: true, hours: 5 });
    put("Task", "t2", { project_id: "p1", is_billable: false, hours: 5 });
    put("Task", "t3", { project_id: "p2", is_billable: true, hours: 5 });
    const { items } = await db.entities.Task.filter({ project_id: "p1", is_billable: true, hours: 5, status: { $ne: "done" } });
    expect(items.map((item) => item.id)).toEqual(["t1"]);
    const [page] = table.log;
    expect(page.filters).toEqual([["entity", "Task"], ["payload->>project_id", "p1"], ["payload->>is_billable", "true"]]);
  });
});

describe("saving a record", () => {
  it("saves only the fields that changed, on top of the latest copy", async () => {
    put("Client", "c1", { company_name: "Kochi Foods", phone: "+91 98470 12345", notes: "Old" });
    const opened = { ...stored("c1") };
    // Someone else changes the phone while this form is open.
    stored("c1").phone = "+91 90000 00000";
    await db.entities.Client.update("c1", { ...opened, notes: "New note" }, { base: opened });
    expect(stored("c1")).toMatchObject({ company_name: "Kochi Foods", phone: "+91 90000 00000", notes: "New note" });
  });

  it("someone else changed the same field: nothing is saved and the error says so", async () => {
    put("Client", "c1", { company_name: "Kochi Foods", notes: "Old" });
    const opened = { ...stored("c1") };
    stored("c1").notes = "Their note";
    const error = await db.entities.Client.update("c1", { ...opened, notes: "My note" }, { base: opened }).catch((caught) => caught);
    expect(isChangedElsewhere(error)).toBe(true);
    expect(error.message).toMatch(/This was changed by someone else/);
    expect(error.fields).toEqual(["notes"]);
    expect(stored("c1").notes).toBe("Their note");
    expect(writes()).toHaveLength(0);
    // Saving again after the warning keeps this person's value, and only that field.
    stored("c1").company_name = "Kochi Foods Pvt Ltd";
    await db.entities.Client.update("c1", { ...opened, notes: "My note" }, { base: opened });
    expect(stored("c1")).toMatchObject({ notes: "My note", company_name: "Kochi Foods Pvt Ltd" });
  });

  it("a save that lands between reading and writing is read again and merged", async () => {
    put("Project", "p1", { name: "Website", status: "active", budget: 5000 });
    const opened = { ...stored("p1") };
    table.beforeWrite = () => { const row = table.rows[0]; row.payload = { ...row.payload, status: "on_hold" }; row.updated_at = "t-other"; };
    await db.entities.Project.update("p1", { ...opened, budget: 8000 }, { base: opened });
    expect(stored("p1")).toMatchObject({ status: "on_hold", budget: 8000 });
    // The first write was refused (the record had changed), the second went through.
    expect(writes()).toHaveLength(2);
    expect(writes()[0].filters).toContainEqual(["updated_at", "t1"]);
  });

  it("nothing changed: nothing is written", async () => {
    put("Expense", "e1", { amount: 2500, description: "Hosting" });
    const opened = { ...stored("e1") };
    await db.entities.Expense.update("e1", { ...opened }, { base: opened });
    expect(writes()).toHaveLength(0);
  });

  it("an activity log both people add to never clashes", async () => {
    put("Task", "t1", { title: "Logo", activity_json: "[\"created\"]" });
    const opened = { ...stored("t1") };
    stored("t1").activity_json = "[\"created\",\"comment\"]";
    await db.entities.Task.update("t1", { ...opened, title: "Logo v2" }, {
      base: opened,
      computed: { activity_json: (latest) => JSON.stringify([...JSON.parse(latest.activity_json), "edited"]) },
    });
    expect(stored("t1")).toMatchObject({ title: "Logo v2", activity_json: "[\"created\",\"comment\",\"edited\"]" });
  });

  it("trims spaces at the start and end of names and titles only", async () => {
    const created = await db.entities.Client.create({ company_name: "  Kochi Foods ", contact_person: " Anjali  Menon ", notes: "  keep my spaces  " });
    expect(created).toMatchObject({ company_name: "Kochi Foods", contact_person: "Anjali  Menon", notes: "  keep my spaces  " });
    put("SocialPost", "s1", { title: "Diwali", caption: "x" });
    await db.entities.SocialPost.update("s1", { title: " Diwali sale ", caption: "  Big offer  " });
    expect(stored("s1")).toMatchObject({ title: "Diwali sale", caption: "  Big offer  " });
  });

  it("a save the database refused, on a record nobody changed, says there is no permission", async () => {
    put("Project", "p1", { name: "Website", budget: 5000 });
    const opened = { ...stored("p1") };
    table.refuse = true;
    await expect(db.entities.Project.update("p1", { ...opened, budget: 9000 }, { base: opened }))
      .rejects.toThrow("You don't have permission to change this.");
    // One try only: it does not retry as if the record kept changing.
    expect(writes()).toHaveLength(1);
    expect(stored("p1").budget).toBe(5000);
  });
});

describe("when a task was finished", () => {
  beforeEach(() => { table.rows = []; table.log = []; table.refuse = false; });

  it("is saved when it becomes Done, by any page, and cleared when it is reopened", async () => {
    put("Task", "t1", { title: "Poster", status: "review" });
    const done = await db.entities.Task.update("t1", { status: "done" });
    expect(done.completed_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    const reopened = await db.entities.Task.update("t1", { status: "in_progress" });
    expect(reopened.completed_at).toBeNull();
  });

  it("an old Done task edited today keeps no finished date (never guessed)", async () => {
    put("Task", "t2", { title: "Old", status: "done" });
    const edited = await db.entities.Task.update("t2", { title: "Old, renamed" });
    expect(edited.completed_at).toBeUndefined();
  });

  it("a task made as Done gets one; other records never do", async () => {
    expect((await db.entities.Task.create({ title: "Quick", status: "done" })).completed_at).toMatch(/T/);
    expect((await db.entities.Lead.create({ name: "X", status: "done" })).completed_at).toBeUndefined();
  });
});
