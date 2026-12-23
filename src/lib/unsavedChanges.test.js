import { describe, it, expect, vi } from "vitest";
import { changedFields, findConflicts, rebaseForm, saveWithoutOverwriting, SaveConflictError } from "./unsavedChanges";

describe("unsaved changes helpers", () => {
  const baseline = { name: "Pumpkin", colour: "#111111", modules: { tasks: true } };

  it("finds only the changed fields, including nested values", () => {
    expect(changedFields({ ...baseline, colour: "#222222" }, baseline)).toEqual({ colour: "#222222" });
    expect(changedFields({ ...baseline, modules: { tasks: false } }, baseline)).toEqual({ modules: { tasks: false } });
    expect(changedFields(baseline, baseline)).toEqual({});
  });

  it("keeps edits and takes newer values for untouched fields", () => {
    const form = { ...baseline, colour: "#222222" };
    const newer = { ...baseline, name: "Pumpkin Media" };
    expect(rebaseForm(form, baseline, newer)).toEqual({ name: "Pumpkin Media", colour: "#222222", modules: { tasks: true } });
  });

  it("reports a conflict only when the stored value moved on for a changed field", () => {
    const changes = { name: "Pumpkin Studio" };
    expect(findConflicts(changes, baseline, baseline)).toEqual([]);
    expect(findConflicts(changes, baseline, { ...baseline, colour: "#999999" })).toEqual([]);
    expect(findConflicts(changes, baseline, { ...baseline, name: "Pumpkin Studio" })).toEqual([]);
    expect(findConflicts(changes, baseline, { ...baseline, name: "Pumpkin Media" }, { name: "Workspace name" }))
      .toEqual([{ key: "name", label: "Workspace name", value: "Pumpkin Media" }]);
  });

  it("saves only the changes, and saves nothing when a changed field moved on elsewhere", async () => {
    const save = vi.fn(async (changes) => changes);
    await saveWithoutOverwriting({ changes: { colour: "#222222" }, baseline, loadStored: async () => ({ ...baseline, name: "Newer" }), save });
    expect(save).toHaveBeenCalledWith({ colour: "#222222" }, { ...baseline, name: "Newer" });

    save.mockClear();
    const attempt = saveWithoutOverwriting({ changes: { name: "Mine" }, baseline, loadStored: async () => ({ ...baseline, name: "Newer" }), save, labels: { name: "Workspace name" } });
    await expect(attempt).rejects.toBeInstanceOf(SaveConflictError);
    await expect(attempt).rejects.toThrow("Workspace name is now “Newer”");
    expect(save).not.toHaveBeenCalled();
  });
});
