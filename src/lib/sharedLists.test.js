import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({ stored: {} }));
vi.mock("@/lib/workspaceSettingsService", () => ({ loadWorkspaceSettings: async () => mocks.stored }));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ user: null }) }));
vi.mock("@/lib/WorkspaceSettingsContext", () => ({ useWorkspaceSettings: () => ({ settings: {} }) }));

import { browserOnlyItems, cleanList, importBrowserLists, saveSharedLists, sharedList } from "./sharedLists";

beforeEach(() => {
  window.localStorage.clear();
  mocks.stored = {};
});

describe("shared lists", () => {
  it("reads the lists from the workspace settings, without repeats or blanks", () => {
    expect(sharedList({ custom_industries: ["Bakery", " bakery ", "", 4, "Jewellery"] }, "industries")).toEqual(["Bakery", "Jewellery"]);
    expect(cleanList("theme_presets", [{ id: "a", label: "Mine" }, { label: "no id" }, { id: "a", label: "Copy" }])).toEqual([{ id: "a", label: "Mine" }]);
  });

  it("finds what this browser has that the workspace does not", () => {
    window.localStorage.setItem("__agency_os_custom_industries__", JSON.stringify(["Bakery", "Jewellery"]));
    window.localStorage.setItem("__agency_os_custom_expense_categories__", JSON.stringify(["Client gifts"]));
    window.localStorage.setItem("__agency_os_custom_budget_types__", "not json");
    expect(browserOnlyItems({ custom_industries: ["bakery"] })).toEqual({ industries: ["Jewellery"], expense_categories: ["Client gifts"] });
  });

  it("saving reads the stored list first, so another admin's addition is kept", async () => {
    mocks.stored = { custom_industries: ["Added by another admin"] };
    const saveSettings = vi.fn(async (changes) => changes);
    await saveSharedLists(saveSettings, { industries: (list) => [...list, "Mine"] });
    expect(saveSettings).toHaveBeenCalledWith({ custom_industries: ["Added by another admin", "Mine"] });
  });

  it("import adds the browser's items to the shared lists and clears the browser copies", async () => {
    window.localStorage.setItem("__agency_os_custom_presets__", JSON.stringify([{ id: "custom_1", label: "My brand", primary: "#e8590c" }]));
    window.localStorage.setItem("__agency_os_custom_budget_types__", JSON.stringify(["Per reel"]));
    mocks.stored = { custom_budget_types: ["Per post"] };
    const saveSettings = vi.fn(async (changes) => changes);
    const count = await importBrowserLists(saveSettings, mocks.stored);
    expect(count).toBe(2);
    expect(saveSettings).toHaveBeenCalledWith({
      custom_theme_presets: [{ id: "custom_1", label: "My brand", primary: "#e8590c" }],
      custom_budget_types: ["Per post", "Per reel"],
    });
    expect(window.localStorage.getItem("__agency_os_custom_presets__")).toBeNull();
  });
});
