import { describe, expect, it } from "vitest";
import { groupPortalPosts, isChangedPostError, responseErrorMessage } from "./portalPosts";

describe("groupPortalPosts", () => {
  it("sorts posts into the three lists and ignores anything else", () => {
    const groups = groupPortalPosts([
      { id: "a", stage: "waiting", approval_deadline: "2027-01-20" },
      { id: "b", stage: "waiting", approval_deadline: "2027-01-10" },
      { id: "c", stage: "approved", client_decided_at: "2027-01-02" },
      { id: "d", stage: "approved", client_decided_at: "2027-01-05" },
      { id: "e", stage: "changes_requested" },
      { id: "f", stage: "something_else" },
    ]);
    expect(groups.waiting.map((post) => post.id)).toEqual(["b", "a"]);
    expect(groups.approved.map((post) => post.id)).toEqual(["d", "c"]);
    expect(groups.changes_requested.map((post) => post.id)).toEqual(["e"]);
  });
});

describe("response errors", () => {
  it("recognises a changed post by code or message", () => {
    expect(isChangedPostError({ code: "P0409" })).toBe(true);
    expect(isChangedPostError({ message: "This post has changed since you opened it. Please review the new version." })).toBe(true);
    expect(isChangedPostError({ message: "Post not found." })).toBe(false);
  });

  it("turns database errors into plain messages", () => {
    expect(responseErrorMessage({ code: "P0409" })).toMatch(/review the new version/);
    expect(responseErrorMessage({ message: "This post is not waiting for your approval." })).toMatch(/no longer waiting/);
    expect(responseErrorMessage({ message: "Please tell us what you would like changed." })).toMatch(/what you would like changed/);
    expect(responseErrorMessage({ message: "connection reset" })).toMatch(/could not save/);
  });
});
