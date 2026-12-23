import { describe, it, expect } from "vitest";
import { resolveSettingsSection, visibleSettingsGroups } from "./settingsSections";

describe("settings sections", () => {
  it("lists every group for admins and only My account for staff", () => {
    expect(visibleSettingsGroups(true).map((g) => g.label)).toEqual(["My account", "Agency", "App", "Access", "Email", "Advanced"]);
    expect(visibleSettingsGroups(false).map((g) => g.label)).toEqual(["My account"]);
  });

  it("resolves addresses, old tab names and the defaults", () => {
    expect(resolveSettingsSection("sign-in", true)).toEqual({ id: "sign-in", redirect: false });
    expect(resolveSettingsSection(undefined, true)).toEqual({ id: "business", redirect: true });
    expect(resolveSettingsSection(undefined, false)).toEqual({ id: "profile", redirect: true });
    expect(resolveSettingsSection("authentication", true)).toEqual({ id: "sign-in", redirect: true });
    expect(resolveSettingsSection("user-settings", false)).toEqual({ id: "profile", redirect: true });
    expect(resolveSettingsSection("business", false)).toEqual({ id: "profile", redirect: true });
    expect(resolveSettingsSection("no-such-page", true)).toEqual({ id: "business", redirect: true });
  });
});
