import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";

const CODE = "a".repeat(64);
const mocks = vi.hoisted(() => ({ invoke: vi.fn(), calls: [] }));
vi.mock("@/lib/supabaseClient", () => ({
  supabase: null,
  isDevelopmentAuthBypass: false,
  isSupabaseConfigured: true,
  requireSupabase: () => ({ functions: { invoke: (...args) => mocks.invoke(...args) } }),
}));
vi.mock("@/lib/dataClient", () => ({ db: { entities: {} } }));

import RequestLink from "./RequestLink";
import { NOT_WORKING } from "@/lib/requestLinks";

const answer = (data) => ({ data, error: null });
const failure = (status, error) => ({ data: null, error: { message: "Edge Function returned a non-2xx status code", context: new Response(JSON.stringify({ error }), { status }) } });

function server({ valid = true, startAnswer, sendAnswer } = {}) {
  mocks.invoke.mockImplementation(async (name, { body }) => {
    const action = body instanceof FormData ? body.get("action") : body.action;
    mocks.calls.push({ name, action, body });
    if (action === "info") return answer(valid ? { valid: true, agency_name: "Pumpkin Media", logo_url: "https://cdn.test/logo.png" } : { valid: false });
    if (action === "start") return startAnswer || answer({ session_id: "s-1" });
    if (action === "file") return answer({ ok: true });
    if (action === "send") return sendAnswer || answer({ ok: true });
    throw new Error("unexpected");
  });
}

const renderAt = (code = CODE) => render(
  <MemoryRouter initialEntries={[`/r/${code}`]}>
    <Routes><Route path="/r/:code" element={<RequestLink />} /></Routes>
  </MemoryRouter>,
);

beforeEach(() => {
  mocks.invoke.mockReset();
  mocks.calls = [];
});

describe("quick request link page", () => {
  it("shows the agency logo and name and the simple form; sends, thanks, and offers Send another", async () => {
    server();
    const user = userEvent.setup();
    const { container } = renderAt();
    expect(await screen.findByText("Pumpkin Media")).toBeInTheDocument();
    expect(container.querySelector("img")).toHaveAttribute("src", "https://cdn.test/logo.png");
    expect(screen.getByLabelText("What do you need?")).toBeInTheDocument();
    expect(screen.getByLabelText("Add photos or files")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Record voice note" })).toBeInTheDocument();
    expect(screen.getByLabelText("Needed by (optional)")).toBeInTheDocument();

    await user.type(screen.getByLabelText("What do you need?"), "Diwali poster please");
    await user.upload(screen.getByLabelText("Add photos or files"), new File(["%PDF-1.7"], "brief.pdf", { type: "application/pdf" }));
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText("Thank you, we received your request")).toBeInTheDocument();
    expect(mocks.calls.map((call) => call.action)).toEqual(["info", "start", "file", "send"]);
    // Only the code is ever sent: never a client id.
    expect(mocks.calls.find((call) => call.action === "send").body).toEqual({ action: "send", code: CODE, session_id: "s-1", message: "Diwali poster please", needed_by: "" });
    await user.click(screen.getByRole("button", { name: "Send another" }));
    expect(screen.getByLabelText("What do you need?")).toHaveValue("");
  });

  it("a wrong, old or turned-off link shows one simple message, with no logo, name or form", async () => {
    server({ valid: false });
    const { container } = renderAt();
    expect(await screen.findByText(NOT_WORKING)).toBeInTheDocument();
    expect(container.querySelector("img")).toBeNull();
    expect(screen.queryByLabelText("What do you need?")).not.toBeInTheDocument();
  });

  it("if the link stops working while sending, the same message shows", async () => {
    server({ startAnswer: failure(404, NOT_WORKING) });
    const user = userEvent.setup();
    renderAt();
    await user.type(await screen.findByLabelText("What do you need?"), "Logo change");
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText(NOT_WORKING)).toBeInTheDocument();
  });

  it("asks for a message or file, refuses files over 20 MB, and keeps what was typed when sending fails", async () => {
    server({ sendAnswer: failure(429, "Too many requests from this link just now. Please try again later, or message us on WhatsApp.") });
    const user = userEvent.setup();
    renderAt();
    await user.click(await screen.findByRole("button", { name: "Send" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Write what you need, or add a file or voice note.");

    const big = new File(["x"], "video.mp4", { type: "video/mp4" });
    Object.defineProperty(big, "size", { value: 21 * 1024 * 1024 });
    await user.upload(screen.getByLabelText("Add photos or files"), big);
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Each file must be 20 MB or smaller.");
    expect(mocks.calls.filter((call) => call.action !== "info")).toEqual([]);

    await user.click(screen.getByRole("button", { name: "Remove video.mp4" }));
    await user.type(screen.getByLabelText("What do you need?"), "Menu card");
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Too many requests from this link just now.");
    expect(screen.getByLabelText("What do you need?")).toHaveValue("Menu card");
  });

  it("at 375px wide the page has no fixed widths wider than the screen, and big tap targets", async () => {
    server();
    window.innerWidth = 375;
    const { container } = renderAt();
    await screen.findByLabelText("What do you need?");
    const classes = [...container.querySelectorAll("[class]")].map((element) => element.getAttribute("class")).join(" ");
    expect(classes).not.toMatch(/\bw-\[(\d{4,}|[4-9]\d\d)px\]|min-w-\[(\d{4,}|[4-9]\d\d)px\]/);
    expect(screen.getByRole("button", { name: "Send" })).toHaveClass("h-14", "w-full");
    expect(screen.getByRole("button", { name: "Record voice note" })).toHaveClass("h-12");
  });
});
