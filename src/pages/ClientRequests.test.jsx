import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";

const mocks = vi.hoisted(() => ({
  user: { id: "admin-1", role: "admin" },
  lists: {},
  update: vi.fn(async (id, patch) => ({ id, ...patch })),
  create: vi.fn(async (data) => ({ id: data.id || "new", ...data })),
  get: vi.fn(async (name, id) => (mocks.lists[name] || []).find((item) => item.id === id) || null),
  service: {
    portalStatuses: vi.fn(async () => ({})),
    recordQuoteAnswer: vi.fn(async () => null),
    markDelivered: vi.fn(async () => null),
    addComment: vi.fn(async () => "c1"),
    linkTask: vi.fn(async () => "t1"),
  },
  toast: vi.fn(),
  copied: [],
}));

vi.mock("@/lib/dataClient", () => {
  const entity = (name) => ({
    list: async () => mocks.lists[name] || [],
    filter: async () => ({ items: [] }),
    get: (...args) => mocks.get(name, ...args),
    update: (...args) => mocks.update(name, ...args),
    create: (...args) => mocks.create(name, ...args),
  });
  return { db: { entities: new Proxy({}, { get: (_t, name) => entity(String(name)) }) } };
});
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ user: mocks.user }) }));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock("@/components/requests/RequestAttachments", () => ({ default: ({ files }) => <p>{files.length} attachments</p> }));
vi.mock("@/lib/clientRequests", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, clientRequestService: mocks.service, copyText: async (text) => { mocks.copied.push(text); } };
});

import ClientRequests from "./ClientRequests";
import { monthInIndia } from "@/lib/clientRequests";

const ASHA = { id: "c-asha", company_name: "Asha Foods", intake_mode: "task", intake_monthly_jobs: "2" };
const BALA = { id: "c-bala", company_name: "Bala Traders" };
const QUOTE = { id: "c-quote", company_name: "Quote House", intake_mode: "quote" };
const job = (over) => ({ client_id: BALA.id, created_by: "", currency: "INR", attachments: [], quote_decision: "pending", ...over });

function Where() { const location = useLocation(); return <p>At {location.pathname}{location.search}</p>; }

function renderPage(path = "/client-requests") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/client-requests" element={<ClientRequests />} />
        <Route path="/tasks" element={<Where />} />
        <Route path="/content-calendar" element={<Where />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  mocks.user = { id: "admin-1", role: "admin" };
  mocks.copied = [];
  Object.values(mocks.service).forEach((fn) => fn.mockClear());
  mocks.update.mockClear();
  mocks.create.mockClear();
  mocks.service.portalStatuses.mockResolvedValue({ [ASHA.id]: "active", [BALA.id]: "none", [QUOTE.id]: "none" });
  window.HTMLElement.prototype.scrollIntoView = () => {};
  mocks.lists = {
    Client: [ASHA, BALA, QUOTE],
    JobRequest: [
      job({ id: "j-new", title: "Brochure", description: "Need a brochure", source: "whatsapp", deadline: "2027-01-05", budget_amount: 5000, attachments: [{ key: "j-new/a.pdf" }, { key: "j-new/v.m4a", voice_note: true }] }),
      job({ id: "j-over", client_id: ASHA.id, title: "Banner", description: "Shop banner", source: "link", created_by: "cust-1" }),
      job({ id: "j-quote", client_id: QUOTE.id, title: "Website", description: "Small site" }),
      job({ id: "j-quoted", title: "Visiting cards", status: "quoted", quote_amount: 4500, quote_notes: "Two rounds of changes" }),
      job({ id: "j-work", title: "Logo", status: "in_progress" }),
      job({ id: "j-done", client_id: ASHA.id, title: "Poster", status: "in_progress", created_by: "cust-1" }),
      job({ id: "j-closed", title: "Old thing", status: "not_taken_up" }),
      job({ id: "j-draft", title: "Draft only", status: "draft" }),
    ].map((item) => ({ status: "submitted", ...item })),
    Task: [
      { id: "t-work", title: "Logo", job_request_id: "j-work", status: "in_progress" },
      { id: "t-done", title: "Poster", job_request_id: "j-done", status: "done", assigned_to: "s1" },
    ],
    RequestIntake: [
      { id: "j-over", client_id: ASHA.id, outcome: "over_plan", month: monthInIndia(), task_id: "" },
      { id: "j-done", client_id: ASHA.id, outcome: "task", month: monthInIndia(), task_id: "t-done" },
      { id: "j-work", client_id: BALA.id, outcome: "task", month: monthInIndia(), task_id: "t-work", needs_staff: true },
      { id: "j-closed", client_id: BALA.id, outcome: "not_taken_up", not_now_reason: "Too small", month: monthInIndia(), task_id: "" },
    ],
    RequestComment: [{ id: "cm1", job_id: "j-done", author_role: "customer", author_name: "Ravi", body: "Please use red" }],
  };
});

const card = async (title) => (await screen.findByRole("article", { name: title }));

describe("Client requests page", () => {
  it("New tab: client, title, source, files, voice notes, needed by and budget; drafts are not shown", async () => {
    renderPage();
    const brochure = await card("Brochure");
    expect(within(brochure).getByText("Bala Traders")).toBeInTheDocument();
    expect(within(brochure).getByText("From WhatsApp")).toBeInTheDocument();
    expect(within(brochure).getByText("1 file, 1 voice note")).toBeInTheDocument();
    expect(within(brochure).getByText(new Date("2027-01-05T00:00:00").toLocaleDateString())).toBeInTheDocument();
    expect(within(brochure).getByText(/5,000/)).toBeInTheDocument();
    expect(screen.queryByText("Draft only")).not.toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /New 3/ })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tab", { name: /Quoted 1/ })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /In progress 2/ })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /Closed 1/ })).toBeInTheDocument();
  });

  it("No portal is shown as plain information, and the plan as 'x of y used this month'", async () => {
    renderPage();
    expect(within(await card("Brochure")).getByText("No portal")).toBeInTheDocument();
    expect(within(await card("Banner")).getByText(/Portal active · 1 of 2 used this month/)).toBeInTheDocument();
    expect(screen.getByRole("list", { name: "Jobs included each month" })).toHaveTextContent("Asha Foods: 1 of 2 used this month");
    expect(within(await card("Banner")).getByText("Over this month's plan")).toBeInTheDocument();
  });

  it("search and client filter", async () => {
    renderPage();
    await card("Brochure");
    fireEvent.change(screen.getByLabelText("Search requests"), { target: { value: "banner" } });
    expect(screen.queryByRole("article", { name: "Brochure" })).not.toBeInTheDocument();
    expect(screen.getByRole("article", { name: "Banner" })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Search requests"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("Client"), { target: { value: QUOTE.id } });
    expect(screen.getAllByRole("article").map((item) => item.getAttribute("aria-label"))).toEqual(["Website"]);
  });

  it("Ask me first: Create task, Add to project, Create content post, Prepare quote and Not now", async () => {
    renderPage();
    const brochure = await card("Brochure");
    for (const name of ["Create task", "Add to project", "Create content post", "Prepare quote", "Not now"]) expect(within(brochure).getByRole("button", { name })).toBeInTheDocument();
    fireEvent.click(within(brochure).getByRole("button", { name: "Create task" }));
    expect(await screen.findByText("At /tasks?fromRequest=j-new")).toBeInTheDocument();
  });

  it("Create content post opens a new post from the request", async () => {
    renderPage();
    fireEvent.click(within(await card("Brochure")).getByRole("button", { name: "Create content post" }));
    expect(await screen.findByText("At /content-calendar?fromRequest=j-new")).toBeInTheDocument();
  });

  it("Quote first: Prepare quote is the main button", async () => {
    renderPage();
    const website = await card("Website");
    const buttons = within(website).getAllByRole("button").map((button) => button.textContent);
    expect(buttons[0]).toBe("Prepare quote");
  });

  it("Not now asks for a reason, closes the request, and keeps the reason private", async () => {
    renderPage();
    fireEvent.click(within(await card("Brochure")).getByRole("button", { name: "Not now" }));
    fireEvent.change(await screen.findByLabelText("Reason"), { target: { value: "Fully booked this month" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Close request" })); });
    expect(mocks.update).toHaveBeenCalledWith("JobRequest", "j-new", { status: "not_taken_up" });
    expect(mocks.create).toHaveBeenCalledWith("RequestIntake", expect.objectContaining({ id: "j-new", outcome: "not_taken_up", not_now_reason: "Fully booked this month" }));
  });

  it("after Not now, the menu's count is told to check again at once", async () => {
    const changed = vi.fn();
    window.addEventListener("agency-os:client-requests-changed", changed);
    renderPage();
    fireEvent.click(within(await card("Brochure")).getByRole("button", { name: "Not now" }));
    fireEvent.change(await screen.findByLabelText("Reason"), { target: { value: "Fully booked" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Close request" })); });
    expect(changed).toHaveBeenCalledTimes(1);
    window.removeEventListener("agency-os:client-requests-changed", changed);
  });

  it("no portal: Client accepted, with how they answered and a note; Copy quote for WhatsApp", async () => {
    renderPage();
    fireEvent.click(await screen.findByRole("tab", { name: /Quoted/ }));
    const cards = await card("Visiting cards");
    await act(async () => { fireEvent.click(within(cards).getByRole("button", { name: "Copy quote for WhatsApp" })); });
    expect(mocks.copied[0]).toContain("Quote: Visiting cards");
    expect(mocks.copied[0]).toContain("Two rounds of changes");
    fireEvent.click(within(cards).getByRole("button", { name: "Client accepted" }));
    fireEvent.change(await screen.findByLabelText("How did they answer?"), { target: { value: "phone" } });
    fireEvent.change(screen.getByLabelText("Note (optional)"), { target: { value: "Called at 4 pm" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Save" })); });
    expect(mocks.service.recordQuoteAnswer).toHaveBeenCalledWith("j-quoted", true, "phone", "Called at 4 pm");
  });

  it("shows an answer we entered as entered by us, never as the client's own click", async () => {
    mocks.lists.RequestIntake.push({ id: "j-quoted", client_id: BALA.id, quote_answer: { accepted: false, via: "whatsapp", note: "Too costly", entered_by_name: "Anu", entered_at: "2026-12-28T10:00:00Z" } });
    mocks.lists.JobRequest = mocks.lists.JobRequest.map((item) => (item.id === "j-quoted" ? { ...item, status: "quote_declined", quote_decision: "declined" } : item));
    renderPage();
    fireEvent.click(await screen.findByRole("tab", { name: /Quoted/ }));
    const cards = await card("Visiting cards");
    expect(within(cards).getByText(/Client declined on WhatsApp · entered by Anu/)).toBeInTheDocument();
    expect(within(cards).getByRole("button", { name: "Revise quote" })).toBeInTheDocument();
    expect(within(cards).getByRole("button", { name: "Close as Not taken up" })).toBeInTheDocument();
  });

  it("after the client accepts: Create task or Create project", async () => {
    mocks.lists.JobRequest = mocks.lists.JobRequest.map((item) => (item.id === "j-quoted" ? { ...item, quote_decision: "accepted" } : item));
    renderPage();
    fireEvent.click(await screen.findByRole("tab", { name: /Quoted/ }));
    const cards = await card("Visiting cards");
    expect(within(cards).getByRole("button", { name: "Create task" })).toBeInTheDocument();
    expect(within(cards).getByRole("button", { name: "Create project" })).toBeInTheDocument();
  });

  it("a done task asks 'Deliver to the client?'; with a portal it opens the task", async () => {
    renderPage();
    fireEvent.click(await screen.findByRole("tab", { name: /In progress/ }));
    const poster = await card("Poster");
    expect(within(poster).getByText("The task is done. Deliver to the client?")).toBeInTheDocument();
    expect(within(poster).getByRole("link", { name: "Deliver in the portal" })).toHaveAttribute("href", "/tasks?task=t-done");
    expect(within(poster).getByText(/Ravi:/)).toBeInTheDocument();
  });

  it("with a portal: Already sent on WhatsApp marks it delivered without the portal", async () => {
    renderPage();
    fireEvent.click(await screen.findByRole("tab", { name: /In progress/ }));
    const poster = await card("Poster");
    expect(within(poster).getByRole("link", { name: "Deliver in the portal" })).toBeInTheDocument();
    fireEvent.click(within(poster).getByRole("button", { name: "Already sent on WhatsApp" }));
    expect(await screen.findByText(/You already gave the work to the client outside the portal/)).toBeInTheDocument();
    expect(screen.getByLabelText("How did you send it?")).toHaveValue("whatsapp");
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Mark as delivered" })); });
    expect(mocks.service.markDelivered).toHaveBeenCalledWith("j-done", "whatsapp", "");
  });

  it("no portal: Deliver offers a WhatsApp message to copy and marks it delivered; never 'portal'", async () => {
    mocks.lists.Task[0] = { ...mocks.lists.Task[0], status: "done" };
    renderPage();
    fireEvent.click(await screen.findByRole("tab", { name: /In progress/ }));
    const logo = await card("Logo");
    expect(within(logo).queryByText(/portal/i, { selector: "a,button" })).not.toBeInTheDocument();
    fireEvent.click(within(logo).getByRole("button", { name: "Deliver" }));
    const message = await screen.findByLabelText("WhatsApp message");
    expect(message).toHaveTextContent("Your work is ready: Logo");
    expect(message.textContent).not.toMatch(/portal/i);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Copy message for WhatsApp" })); });
    expect(mocks.copied[0]).toContain("Your work is ready: Logo");
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Mark as delivered" })); });
    expect(mocks.service.markDelivered).toHaveBeenCalledWith("j-work", "whatsapp", "");
  });

  it("a task with nobody on it says 'Needs a staff member'; Extra, not in the plan can be ticked", async () => {
    renderPage();
    fireEvent.click(await screen.findByRole("tab", { name: /In progress/ }));
    const logo = await card("Logo");
    expect(within(logo).getByText("Needs a staff member")).toBeInTheDocument();
    await act(async () => { fireEvent.click(within(logo).getByLabelText("Extra, not in the plan")); });
    expect(mocks.update).toHaveBeenCalledWith("RequestIntake", "j-work", { extra: true }, expect.anything());
  });

  it("Closed: Not taken up, with the private reason for admins", async () => {
    renderPage();
    fireEvent.click(await screen.findByRole("tab", { name: /Closed/ }));
    expect(within(await card("Old thing")).getByText("Not now: Too small")).toBeInTheDocument();
  });

  it("?request= opens that request on its tab; one that is gone says so", async () => {
    renderPage("/client-requests?request=j-done");
    expect(await card("Poster")).toHaveAttribute("aria-current", "true");
    expect(screen.getByRole("tab", { name: /In progress/ })).toHaveAttribute("aria-selected", "true");
  });

  it("?request= for a request that is gone", async () => {
    renderPage("/client-requests?request=gone");
    expect(await screen.findByText("You no longer have access to that request, or it was removed.")).toBeInTheDocument();
  });

  it("staff: no setting, plan, private notes or admin buttons; they keep Prepare quote and Open task", async () => {
    mocks.user = { id: "s1", role: "user" };
    renderPage();
    const brochure = await card("Brochure");
    expect(within(brochure).getByRole("button", { name: "Prepare quote" })).toBeInTheDocument();
    for (const name of ["Create task", "Not now", "Add to project"]) expect(within(brochure).queryByRole("button", { name })).not.toBeInTheDocument();
    expect(screen.queryByText(/used this month/)).not.toBeInTheDocument();
    expect(screen.queryByText("No portal")).not.toBeInTheDocument();
    expect(mocks.service.portalStatuses).not.toHaveBeenCalled();
  });

  it("an open form keeps what was typed when the window loses and regains focus", async () => {
    renderPage();
    fireEvent.click(within(await card("Brochure")).getByRole("button", { name: "Not now" }));
    fireEvent.change(await screen.findByLabelText("Reason"), { target: { value: "Half typed" } });
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("blur"));
      window.dispatchEvent(new Event("focus"));
    });
    expect(screen.getByLabelText("Reason")).toHaveValue("Half typed");
  });
});
