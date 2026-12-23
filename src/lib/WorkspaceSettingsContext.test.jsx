import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, waitFor } from "@testing-library/react";

const mocks = vi.hoisted(() => ({ load: vi.fn(), save: vi.fn(), user: { id: "admin-1", role: "admin" } }));
// One user object, as the real sign-in gives: a new one each render would reload settings each render.
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ user: mocks.user }) }));
vi.mock("@/lib/workspaceSettingsService", () => ({ loadWorkspaceSettings: mocks.load, saveWorkspaceSettings: mocks.save }));

import { WorkspaceSettingsProvider, useWorkspaceSettings } from "./WorkspaceSettingsContext";
import { SaveConflictError } from "./unsavedChanges";

let context;
function Probe() {
  context = useWorkspaceSettings();
  return null;
}

describe("saving workspace settings", () => {
  beforeEach(() => {
    mocks.load.mockReset();
    mocks.save.mockReset();
    mocks.load.mockResolvedValue({ id: "ws-1", workspace_name: "Pumpkin", logo_url: "logo.png" });
    mocks.save.mockImplementation(async (changes) => ({ id: "ws-1", workspace_name: "Pumpkin", logo_url: "logo.png", ...changes }));
  });

  async function setup() {
    render(<WorkspaceSettingsProvider><Probe /></WorkspaceSettingsProvider>);
    await waitFor(() => expect(context.loading).toBe(false));
  }

  it("sends only the changed fields, not the name or modules it did not change", async () => {
    await setup();
    await context.saveSettings({ agency_phone: "+91 1" }, { baseline: context.settings });
    expect(mocks.save).toHaveBeenCalledWith({ agency_phone: "+91 1" });
  });

  it("refuses, saving nothing, when a changed field was saved elsewhere", async () => {
    await setup();
    const baseline = context.settings;
    mocks.load.mockResolvedValue({ id: "ws-1", workspace_name: "Pumpkin Media" });
    await expect(context.saveSettings({ workspace_name: "Pumpkin Studio" }, { baseline, labels: { workspace_name: "Workspace name" } }))
      .rejects.toBeInstanceOf(SaveConflictError);
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("still writes modules as before when they change", async () => {
    await setup();
    await context.saveSettings({ enabled_modules: { ...context.settings.enabled_modules, tasks: false } }, { baseline: context.settings });
    const sent = mocks.save.mock.calls[0][0];
    expect(Object.keys(sent)).toEqual(["enabled_modules_json"]);
    expect(JSON.parse(sent.enabled_modules_json)).toMatchObject({ tasks: false, dashboard: true });
  });
});
