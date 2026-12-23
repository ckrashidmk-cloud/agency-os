import { describe, it, expect, beforeEach } from "vitest";
import { projectConflict, readLastClient, rememberLastClient, taskClientId, taskNeedsClient } from "./taskClient";

const projectMap = { pA: { id: "pA", client_id: "cA" }, pNone: { id: "pNone", client_id: "" } };

describe("taskClientId", () => {
  it("uses the task's own client first, then its project's", () => {
    expect(taskClientId({ client_id: "cX", project_id: "pA" }, projectMap)).toBe("cX");
    expect(taskClientId({ client_id: "", project_id: "pA" }, projectMap)).toBe("cA");
    expect(taskClientId({ project_id: "pNone" }, projectMap)).toBe("");
    expect(taskClientId(null, projectMap)).toBe("");
  });
});

describe("taskNeedsClient", () => {
  it("is true only when neither the task nor its project has a client", () => {
    expect(taskNeedsClient({ client_id: "" }, projectMap)).toBe(true);
    expect(taskNeedsClient({ project_id: "pNone" }, projectMap)).toBe(true);
    expect(taskNeedsClient({ project_id: "pA" }, projectMap)).toBe(false);
    expect(taskNeedsClient({ client_id: "cX" }, projectMap)).toBe(false);
  });
});

describe("projectConflict", () => {
  it("flags a project that belongs to a different client", () => {
    expect(projectConflict({ project_id: "pA" }, "cB", projectMap)).toBe(true);
    expect(projectConflict({ project_id: "pA" }, "cA", projectMap)).toBe(false);
    expect(projectConflict({ project_id: "pNone" }, "cB", projectMap)).toBe(false);
    expect(projectConflict({}, "cB", projectMap)).toBe(false);
  });
});

describe("last quick-add client", () => {
  beforeEach(() => window.localStorage.clear());

  it("is remembered per user on this device", () => {
    rememberLastClient("u1", "cA");
    expect(readLastClient("u1")).toBe("cA");
    expect(readLastClient("u2")).toBe("");
    rememberLastClient("u1", "");
    expect(readLastClient("u1")).toBe("");
  });
});
