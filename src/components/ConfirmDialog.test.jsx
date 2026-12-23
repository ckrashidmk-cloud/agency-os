import { describe, it, expect } from "vitest";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { confirmAction } from "./ConfirmDialog";

// The shared host is mounted for every test by src/test/setup.js, as App.jsx does in the app.
describe("shared confirmation dialog", () => {
  it("names the item, says what happens, focuses Cancel first and shows a red Delete", async () => {
    const answer = confirmAction({
      title: "Delete the task “Launch post”?",
      description: "This cannot be undone.",
      confirmLabel: "Delete task",
      destructive: true,
    });
    const dialog = await screen.findByRole("alertdialog", { name: "Delete the task “Launch post”?" });
    expect(dialog).toHaveAccessibleDescription("This cannot be undone.");
    const cancel = within(dialog).getByRole("button", { name: "Cancel" });
    expect(cancel).toHaveFocus();
    expect(within(dialog).getByRole("button", { name: "Delete task" })).toHaveClass("bg-destructive");
    await userEvent.keyboard("{Enter}");
    await expect(answer).resolves.toBe(false);
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("resolves true on the confirm button and false on Escape", async () => {
    const yes = confirmAction({ title: "Convert “Website” into a project?", confirmLabel: "Convert to project" });
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Convert to project" }));
    await expect(yes).resolves.toBe(true);

    const no = confirmAction({ title: "Sign out now?", confirmLabel: "Sign out" });
    expect(await screen.findByRole("alertdialog", { name: "Sign out now?" })).toBeInTheDocument();
    expect(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Sign out" })).not.toHaveClass("bg-destructive");
    await userEvent.keyboard("{Escape}");
    await expect(no).resolves.toBe(false);
  });

  it("shows a second request after the first is answered", async () => {
    const first = confirmAction({ title: "First?", confirmLabel: "Yes" });
    const second = confirmAction({ title: "Second?", confirmLabel: "Yes" });
    await userEvent.click(within(await screen.findByRole("alertdialog", { name: "First?" })).getByRole("button", { name: "Yes" }));
    await expect(first).resolves.toBe(true);
    await userEvent.click(within(await screen.findByRole("alertdialog", { name: "Second?" })).getByRole("button", { name: "Cancel" }));
    await expect(second).resolves.toBe(false);
  });
});
