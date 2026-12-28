import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const service = vi.hoisted(() => ({ listPosts: vi.fn(), respondToPost: vi.fn() }));
vi.mock("@/lib/customerPortalService", () => ({ customerPortalService: service }));
const toast = vi.hoisted(() => vi.fn());
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast }) }));

const { default: CustomerContent } = await import("./CustomerContent");
const { MemoryRouter } = await import("react-router-dom");
// The page reads ?post= (from a notification), so it needs a router.
const renderPage = (path = "/portal/content") => render(<MemoryRouter initialEntries={[path]}><CustomerContent /></MemoryRouter>);

const waiting = {
  id: "p1", stage: "waiting", title: "Festive offer", caption: "Big savings this week", hashtags: "#acme",
  platforms: ["instagram_post", "facebook"], content_format: "Carousel", publish_date: "2027-01-20",
  publish_time: "10:00", approval_deadline: "2027-01-15", media: [{ url: "https://cdn/x.jpg", type: "image", name: "x.jpg" }],
  version: "v1",
};
const approved = { id: "p2", stage: "approved", title: "New year", platforms: ["facebook"], publish_date: "2027-01-01", media: [], client_decision: "approved", client_comment: "Lovely", version: "v9" };
const agencyApproved = { id: "p3", stage: "approved", title: "Agency pick", platforms: ["facebook"], publish_date: "2027-01-02", media: [], client_decision: "", version: "v3" };

async function openWaiting() {
  renderPage();
  await userEvent.click(await screen.findByRole("button", { name: /Festive offer/ }));
  return screen.findByRole("dialog");
}

beforeEach(() => {
  vi.clearAllMocks();
  service.listPosts.mockResolvedValue([waiting, approved]);
  service.respondToPost.mockResolvedValue("approved");
});

describe("CustomerContent", () => {
  it("lists posts waiting for the client first, with counts", async () => {
    renderPage();
    expect(await screen.findByRole("button", { name: /Festive offer/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /New year/ })).toBeNull();
    expect(screen.getByRole("tab", { name: /Waiting for you\s*1/ })).toHaveAttribute("aria-selected", "true");
    await userEvent.click(screen.getByRole("tab", { name: /Approved/ }));
    expect(screen.getByRole("button", { name: /New year/ })).toBeInTheDocument();
  });

  it("previews media, caption and publish date", async () => {
    const dialog = await openWaiting();
    expect(within(dialog).getByRole("img", { name: "x.jpg" })).toHaveAttribute("src", "https://cdn/x.jpg");
    expect(within(dialog).getByText("Big savings this week")).toBeInTheDocument();
    expect(within(dialog).getByText(/at 10:00/)).toBeInTheDocument();
  });

  it("asks for confirmation before approving, then sends the version the client saw", async () => {
    const dialog = await openWaiting();
    await userEvent.click(within(dialog).getByRole("button", { name: "Approve" }));
    expect(service.respondToPost).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole("button", { name: "Yes, approve" }));
    expect(service.respondToPost).toHaveBeenCalledWith("p1", { approve: true, comment: "", version: "v1" });
    await waitFor(() => expect(service.listPosts).toHaveBeenCalledTimes(2));
  });

  it("requires a comment to request changes", async () => {
    const dialog = await openWaiting();
    await userEvent.click(within(dialog).getByRole("button", { name: "Request changes" }));
    const send = within(dialog).getByRole("button", { name: "Send request" });
    expect(send).toBeDisabled();
    await userEvent.type(within(dialog).getByLabelText(/What would you like changed/), "Use the blue logo");
    await userEvent.click(send);
    expect(service.respondToPost).toHaveBeenCalledWith("p1", { approve: false, comment: "Use the blue logo", version: "v1" });
  });

  it("asks the client to review again when the post changed, and reloads it", async () => {
    service.respondToPost.mockRejectedValueOnce({ code: "P0409", message: "This post has changed since you opened it. Please review the new version." });
    service.listPosts.mockResolvedValueOnce([waiting, approved]).mockResolvedValueOnce([{ ...waiting, caption: "Updated", version: "v2" }, approved]);
    const dialog = await openWaiting();
    await userEvent.click(within(dialog).getByRole("button", { name: "Approve" }));
    await userEvent.click(within(dialog).getByRole("button", { name: "Yes, approve" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Please review the new version.");
    expect(await within(dialog).findByText("Updated")).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: "Approve" }));
    await userEvent.click(within(dialog).getByRole("button", { name: "Yes, approve" }));
    expect(service.respondToPost).toHaveBeenLastCalledWith("p1", { approve: true, comment: "", version: "v2" });
  });

  it("shows no response buttons on decided posts", async () => {
    renderPage();
    await userEvent.click(await screen.findByRole("tab", { name: /Approved/ }));
    await userEvent.click(screen.getByRole("button", { name: /New year/ }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).queryByRole("button", { name: "Approve" })).toBeNull();
    expect(within(dialog).getByText(/Lovely/)).toBeInTheDocument();
  });

  it("explains empty lists and load failures", async () => {
    service.listPosts.mockResolvedValueOnce([]);
    const { unmount } = renderPage();
    expect(await screen.findByText(/Nothing is waiting for your approval/)).toBeInTheDocument();
    unmount();
    service.listPosts.mockRejectedValueOnce(new Error("offline"));
    renderPage();
    expect(await screen.findByRole("alert")).toHaveTextContent(/could not load your posts/);
  });
});

describe("CustomerContent approval labels and earlier comments", () => {
  it("says the client approved only when they did, and credits the agency otherwise", async () => {
    service.listPosts.mockResolvedValue([approved, agencyApproved]);
    renderPage();
    await userEvent.click(await screen.findByRole("tab", { name: /Approved/ }));
    expect(within(screen.getByRole("button", { name: /New year/ })).getByText("You approved this post")).toBeInTheDocument();
    expect(within(screen.getByRole("button", { name: /Agency pick/ })).getByText("Approved by your agency")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /Agency pick/ }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/Approved by your agency/)).toBeInTheDocument();
    expect(within(dialog).queryByText(/You approved/)).toBeNull();
  });

  it("shows the earlier comment on a post sent back for another review", async () => {
    service.listPosts.mockResolvedValue([{ ...waiting, client_previous_comment: "Use the blue logo" }]);
    renderPage();
    expect(await screen.findByText(/Your previous comment: “Use the blue logo”/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /Festive offer/ }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/Your previous comment:/)).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Approve" })).toBeInTheDocument();
  });

  it("shows a post without a caption as still being prepared: no Approve, but changes can be requested", async () => {
    service.listPosts.mockResolvedValue([{ ...waiting, caption: "" }]);
    const dialog = await openWaiting();
    expect(within(dialog).getByText(/This post is still being prepared/)).toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: "Approve" })).toBeNull();
    await userEvent.click(within(dialog).getByRole("button", { name: /Request changes/ }));
    expect(within(dialog).getByRole("button", { name: "Send request" })).toBeInTheDocument();
  });

  it("when the database says the post is not ready, says it is still being prepared instead of an error", async () => {
    service.respondToPost.mockRejectedValue(Object.assign(new Error("This post is still being prepared."), { code: "P0422" }));
    const dialog = await openWaiting();
    await userEvent.click(within(dialog).getByRole("button", { name: "Approve" }));
    await userEvent.click(within(dialog).getByRole("button", { name: "Yes, approve" }));
    expect(await within(dialog).findByText(/This post is still being prepared/)).toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: "Approve" })).toBeNull();
    expect(toast).not.toHaveBeenCalledWith(expect.objectContaining({ variant: "destructive" }));
  });
});

describe("a link to one post (from a notification)", () => {
  it("?post= opens that post on its tab", async () => {
    renderPage("/portal/content?post=p2");
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("New year");
    // Behind the open dialog.
    expect(screen.getByRole("tab", { name: /Approved/, hidden: true })).toHaveAttribute("aria-selected", "true");
  });

  it("a post the customer can no longer see does not open, and says so", async () => {
    renderPage("/portal/content?post=other-client-post");
    expect(await screen.findByText("This post is no longer available to you.")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
