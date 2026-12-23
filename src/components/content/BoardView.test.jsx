import React from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import BoardView from "./BoardView";

const posts = [
  { id: "p1", title: "Reel", platform: "instagram_reel", workflow_stage: "writing", status: "draft" },
  { id: "p2", title: "Recap", platform: "linkedin", workflow_stage: "published", status: "published" },
];

const optionsFor = (title) => within(screen.getByRole("combobox", { name: `Move ${title} to` }))
  .getAllByRole("option").map((option) => option.value).filter(Boolean);

describe("BoardView move menu", () => {
  it("offers staff only the production stages", () => {
    render(<BoardView posts={posts} isAdmin={false} onMove={() => {}} onOpen={() => {}} />);
    expect(optionsFor("Reel")).toEqual(["planned", "design", "internal_review", "client_approval"]);
  });

  it("gives staff no move menu on a published post", () => {
    render(<BoardView posts={posts} isAdmin={false} onMove={() => {}} onOpen={() => {}} />);
    expect(screen.queryByRole("combobox", { name: "Move Recap to" })).toBeNull();
  });

  it("lets an admin approve and passes the move on", async () => {
    const onMove = vi.fn();
    render(<BoardView posts={posts} isAdmin onMove={onMove} onOpen={() => {}} />);
    expect(optionsFor("Reel")).toContain("approved");
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Move Reel to" }), "approved");
    expect(onMove).toHaveBeenCalledWith(posts[0], "approved");
  });
});
