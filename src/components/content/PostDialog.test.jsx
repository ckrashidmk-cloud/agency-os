import React from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import PostDialog from "./PostDialog";

const copied = vi.hoisted(() => []);
vi.mock("@/lib/clientRequests", async (importOriginal) => ({ ...(await importOriginal()), copyText: async (text) => { copied.push(text); } }));

const clients = [{ id: "c1", company_name: "Acme" }];
const base = {
  id: "p1", client_id: "c1", title: "Festive reel", caption: "Old caption", platform: "instagram_reel",
  publish_date: "2027-01-20", internal_notes: "", reference_links: "",
};
const assets = [{ id: "m1", post_id: "p1", file_url: "https://x/a.jpg", asset_type: "image", file_name: "a.jpg" }];

function renderDialog(post, { isAdmin = false, userId = "me", onSave = vi.fn().mockResolvedValue() } = {}) {
  render(<PostDialog open onOpenChange={() => {}} post={post} clients={clients} assets={assets} isAdmin={isAdmin} currentUserId={userId} onSave={onSave} />);
  return onSave;
}

describe("PostDialog for staff on an approved post", () => {
  const approved = { ...base, workflow_stage: "approved", status: "client_review" };

  it("shows it read-only with the reopen message", () => {
    renderDialog(approved);
    expect(screen.getByRole("status")).toHaveTextContent("This post is approved. Ask an admin to reopen it.");
    expect(screen.getByDisplayValue("Festive reel")).toBeDisabled();
    expect(screen.getByDisplayValue("Old caption")).toBeDisabled();
    expect(screen.queryByRole("button", { name: /Submit for/ })).toBeNull();
  });

  it("hides adding and removing media", () => {
    renderDialog(approved);
    expect(screen.queryByRole("button", { name: /Add image\/video/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Remove a.jpg" })).toBeNull();
  });

  it("saves internal notes only", async () => {
    const onSave = renderDialog(approved);
    await userEvent.type(screen.getByLabelText("Internal notes"), "Fix typo");
    await userEvent.click(screen.getByRole("button", { name: "Save notes" }));
    expect(onSave).toHaveBeenCalledWith({ internal_notes: "Fix typo" }, [], [], { action: "notes" });
  });

  it("uses the scheduled wording on a scheduled post", () => {
    renderDialog({ ...approved, workflow_stage: "scheduled", status: "scheduled" });
    expect(screen.getByRole("status")).toHaveTextContent("This post is scheduled. Ask an admin to reopen it.");
  });

  it("does not offer Reopen to staff", () => {
    renderDialog(approved);
    expect(screen.queryByRole("button", { name: "Reopen for changes" })).toBeNull();
  });
});

describe("PostDialog for admins", () => {
  it("reopens an approved post to revisions", async () => {
    const onSave = renderDialog({ ...base, workflow_stage: "approved", status: "client_review" }, { isAdmin: true });
    expect(screen.queryByRole("status")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Reopen for changes" }));
    expect(onSave).toHaveBeenCalledTimes(1);
    const [data, , , options] = onSave.mock.calls[0];
    expect(data).toMatchObject({ workflow_stage: "revisions", status: "needs_edit" });
    expect(options).toEqual({ action: "reopen" });
  });

  it("does not show Reopen on a post in production", () => {
    renderDialog({ ...base, workflow_stage: "writing", status: "draft" }, { isAdmin: true });
    expect(screen.queryByRole("button", { name: "Reopen for changes" })).toBeNull();
  });
});

describe("PostDialog for staff in revisions and writing", () => {
  it("hides the submit buttons for a post in revisions (only writing or design are allowed)", () => {
    renderDialog({ ...base, workflow_stage: "revisions", status: "needs_edit" });
    expect(screen.queryByRole("button", { name: "Save Draft" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Submit for/ })).toBeNull();
    expect(screen.getByDisplayValue("Festive reel")).not.toBeDisabled();
  });

  it("keeps editing open on a post in writing, with the client fixed", () => {
    renderDialog({ ...base, workflow_stage: "writing", status: "draft" });
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByDisplayValue("Festive reel")).not.toBeDisabled();
    expect(screen.getByRole("button", { name: "Submit for Internal Review" })).toBeEnabled();
    expect(screen.getByRole("combobox", { name: /client/i })).toBeDisabled();
  });
});

describe("PostDialog media removal for staff", () => {
  it("offers Remove on media of their own post in production", () => {
    renderDialog({ ...base, workflow_stage: "design", status: "draft", assigned_designer: "me" });
    expect(screen.getByRole("button", { name: "Remove a.jpg" })).toBeInTheDocument();
  });

  it("hides Remove on someone else's post", () => {
    renderDialog({ ...base, workflow_stage: "design", status: "draft", assigned_designer: "someone-else" });
    expect(screen.queryByRole("button", { name: "Remove a.jpg" })).toBeNull();
  });
});

describe("PostDialog client decision", () => {
  it("shows the client's requested changes and comment", () => {
    renderDialog({ ...base, workflow_stage: "revisions", status: "needs_edit", client_decision: "changes_requested", client_decision_comment: "Use the blue logo", client_decided_by_name: "Priya", client_decided_at: "2027-01-12T10:00:00Z" });
    const note = screen.getByRole("note", { name: "Client decision" });
    expect(note).toHaveTextContent("Changes requested by the client by Priya");
    expect(note).toHaveTextContent("Use the blue logo");
  });

  it("says the agency approved it when the client did not", () => {
    renderDialog({ ...base, workflow_stage: "approved", status: "client_review" }, { isAdmin: true });
    const note = screen.getByRole("note", { name: "Client decision" });
    expect(note).toHaveTextContent("Approved by the agency");
    expect(note).not.toHaveTextContent("by the client");
  });

  it("keeps the client's earlier comment visible after a reopen", () => {
    renderDialog({ ...base, workflow_stage: "revisions", status: "needs_edit", client_previous_comment: "Perfect" }, { isAdmin: true });
    expect(screen.getByRole("note", { name: "Client decision" })).toHaveTextContent("Earlier client comment: “Perfect”");
  });

  it("shows nothing for a post in production with no client history", () => {
    renderDialog({ ...base, workflow_stage: "writing", status: "draft" });
    expect(screen.queryByRole("note", { name: "Client decision" })).toBeNull();
  });

  it("shows the client's approval", () => {
    renderDialog({ ...base, workflow_stage: "approved", status: "client_review", client_decision: "approved", client_decided_by_name: "Priya" }, { isAdmin: true });
    expect(screen.getByRole("note", { name: "Client decision" })).toHaveTextContent("Approved by the client by Priya");
  });
});

describe("PostDialog on a post the client approved", () => {
  const clientApproved = { ...base, workflow_stage: "approved", status: "client_review", client_decision: "approved", client_decided_by_name: "Priya" };

  it("warns the admin before saving a change the client would see", async () => {
    const onSave = renderDialog(clientApproved, { isAdmin: true });
    const caption = screen.getByDisplayValue("Old caption");
    await userEvent.clear(caption);
    await userEvent.type(caption, "New caption");
    await userEvent.click(screen.getByRole("button", { name: "Save Changes" }));
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByRole("alertdialog")).toHaveTextContent("The client approved this post.");
    await userEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("saves and sends it back to the client", async () => {
    const onSave = renderDialog(clientApproved, { isAdmin: true });
    await userEvent.type(screen.getByDisplayValue("Festive reel"), " v2");
    await userEvent.click(screen.getByRole("button", { name: "Save Changes" }));
    await userEvent.click(screen.getByRole("button", { name: "Save and send back to the client" }));
    expect(onSave).toHaveBeenCalledTimes(1);
    const [data, , , options] = onSave.mock.calls[0];
    expect(data).toMatchObject({ title: "Festive reel v2", workflow_stage: "client_approval", status: "client_review" });
    expect(options).toEqual({ action: "send_back" });
  });

  it("saves internal changes without asking", async () => {
    const onSave = renderDialog(clientApproved, { isAdmin: true });
    await userEvent.type(screen.getByLabelText("Internal notes"), "Booked for Tuesday");
    await userEvent.click(screen.getByRole("button", { name: "Save Changes" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ internal_notes: "Booked for Tuesday", workflow_stage: "approved" }), [], [], { action: "save" });
  });

  it("does not ask when the agency approved it", async () => {
    const onSave = renderDialog({ ...clientApproved, client_decision: "" }, { isAdmin: true });
    await userEvent.type(screen.getByDisplayValue("Old caption"), "!");
    await userEvent.click(screen.getByRole("button", { name: "Save Changes" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(onSave).toHaveBeenCalledTimes(1);
  });
});

describe("a post must have a caption and an image or video before the client sees it", () => {
  const draft = { ...base, workflow_stage: "internal_review", status: "internal_review" };

  it("says what is missing and does not send it", async () => {
    const onSave = vi.fn().mockResolvedValue();
    render(<PostDialog open onOpenChange={() => {}} post={{ ...draft, caption: "" }} clients={clients} assets={[]} isAdmin currentUserId="me" onSave={onSave} />);
    await userEvent.click(screen.getByRole("button", { name: "Submit for Client Approval" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Add a caption and at least one image or video before sending this to the client.");
    expect(onSave).not.toHaveBeenCalled();
  });

  it("an admin can send a text-only post with No image needed", async () => {
    const onSave = vi.fn().mockResolvedValue();
    render(<PostDialog open onOpenChange={() => {}} post={draft} clients={clients} assets={[]} isAdmin currentUserId="me" onSave={onSave} />);
    await userEvent.click(screen.getByLabelText(/No image needed/));
    await userEvent.click(screen.getByRole("button", { name: "Submit for Client Approval" }));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ workflow_stage: "client_approval", no_media_needed: true }), expect.anything(), expect.anything(), expect.anything());
  });

  it("staff do not see No image needed", () => {
    renderDialog(draft);
    expect(screen.queryByLabelText(/No image needed/)).toBeNull();
  });

  it("sends a post with a caption and an image", async () => {
    const onSave = renderDialog(draft);
    await userEvent.click(screen.getByRole("button", { name: "Submit for Client Approval" }));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ workflow_stage: "client_approval" }), expect.anything(), expect.anything(), expect.anything());
  });
});

describe("PostDialog without a portal: approval on WhatsApp", () => {
  const review = { ...base, workflow_stage: "client_review", status: "client_review" };

  it("an admin copies the caption with a short approval message", async () => {
    copied.length = 0;
    renderDialog(review, { isAdmin: true });
    await userEvent.click(screen.getByRole("button", { name: "Copy for WhatsApp" }));
    expect(copied[0]).toContain("Old caption");
    expect(copied[0]).toContain("reply YES");
    expect(copied[0]).not.toMatch(/portal/i);
  });

  it("records 'Approved by client on WhatsApp' with a note, as its own action", async () => {
    const onSave = renderDialog(review, { isAdmin: true });
    await userEvent.click(screen.getByRole("button", { name: "Client approved on WhatsApp" }));
    await userEvent.type(screen.getByLabelText("Note (optional)"), "Said OK at 4 pm");
    await userEvent.click(screen.getByRole("button", { name: "Save: approved by client on WhatsApp" }));
    const [data, , , options] = onSave.mock.calls[0];
    expect(options).toEqual({ action: "whatsapp_approved" });
    expect(data).toMatchObject({ workflow_stage: "approved", whatsapp_approval: { note: "Said OK at 4 pm" } });
    // Who entered it and when are set by the database, and the client's own decision is not touched.
    expect(data.whatsapp_approval).not.toHaveProperty("entered_by");
    expect(data).not.toHaveProperty("client_decision");
  });

  it("shows it as entered by us, never as the client's own click", () => {
    renderDialog({ ...review, workflow_stage: "approved", whatsapp_approval: { note: "OK", entered_by_name: "Anu", entered_at: "2026-12-28T10:00:00Z" } }, { isAdmin: true });
    expect(screen.getByText(/Approved by client on WhatsApp · entered by Anu/)).toHaveAttribute("role", "note");
  });

  it("staff cannot record it", () => {
    renderDialog(review);
    expect(screen.queryByRole("button", { name: "Client approved on WhatsApp" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Copy for WhatsApp" })).toBeNull();
  });
});
