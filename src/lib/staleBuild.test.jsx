import React, { Suspense } from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { isStaleBuildError, noticeStaleBuild, reloadOnce, resetStaleBuildState } from "./staleBuild";
import { RELOAD_GIVE_UP_MS, lazyPage } from "./lazyPage";
import { NewVersionBanner, PageErrorBoundary } from "@/components/NewVersionNotice";

const missingFile = () => new TypeError("Failed to fetch dynamically imported module: https://app.example/assets/Invoices-old.js");
const reload = vi.fn();

beforeEach(() => {
  resetStaleBuildState();
  reload.mockReset();
  Object.defineProperty(window, "location", { configurable: true, value: { ...window.location, reload } });
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

function show(Page) {
  return render(
    <>
      <PageErrorBoundary>
        <Suspense fallback={<p>Loading…</p>}><Page /></Suspense>
      </PageErrorBoundary>
      <NewVersionBanner />
    </>,
  );
}

describe("missing page files after a deploy", () => {
  it("knows the errors browsers give for a missing page file", () => {
    expect(isStaleBuildError(missingFile())).toBe(true);
    expect(isStaleBuildError(new TypeError("error loading dynamically imported module"))).toBe(true);
    expect(isStaleBuildError(new TypeError("Importing a module script failed."))).toBe(true);
    expect(isStaleBuildError(new Error("Unable to preload CSS for /assets/index-old.css"))).toBe(true);
    expect(isStaleBuildError(new Error("Cannot read properties of undefined"))).toBe(false);
  });

  it("reloads only once in a short time", () => {
    expect(reloadOnce(1_000_000)).toBe(true);
    expect(reloadOnce(1_010_000)).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
    // Long after, a new deploy may reload again.
    expect(reloadOnce(1_200_000)).toBe(true);
  });

  it("first failure: reloads the page once", async () => {
    // A pretend clock: the 8-second give-up timer must not go off in a later test
    // (it did when the whole suite ran slowly).
    vi.useFakeTimers();
    const Page = lazyPage(() => Promise.reject(missingFile()));
    show(Page);
    await act(async () => {});
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("if the reload is held up, it stops showing Loading… and offers Refresh", async () => {
    vi.useFakeTimers();
    const Page = lazyPage(() => Promise.reject(missingFile()));
    show(Page);
    await act(async () => {});
    expect(screen.getByText("Loading…")).toBeInTheDocument();
    await act(async () => { vi.advanceTimersByTime(RELOAD_GIVE_UP_MS); });
    expect(screen.queryByText("Loading…")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "New version available" })).toBeInTheDocument();
    expect(screen.getByText("New version available. Refresh to keep working.")).toBeInTheDocument();
  });

  it("a second failure right after a reload shows New version available: Refresh, and Refresh reloads", async () => {
    reloadOnce(Date.now());
    reload.mockReset();
    const Page = lazyPage(() => Promise.reject(missingFile()));
    show(Page);
    expect(await screen.findByRole("heading", { name: "New version available" })).toBeInTheDocument();
    expect(reload).not.toHaveBeenCalled();
    const buttons = screen.getAllByRole("button", { name: "Refresh" });
    expect(buttons).toHaveLength(2);
    buttons[0].click();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("another error is not called a new version, but still offers Refresh", async () => {
    const Page = lazyPage(() => Promise.reject(new Error("boom")));
    show(Page);
    expect(await screen.findByRole("heading", { name: "This page could not be shown" })).toBeInTheDocument();
    expect(reload).not.toHaveBeenCalled();
    expect(screen.queryByText("New version available. Refresh to keep working.")).not.toBeInTheDocument();
  });

  it("a PDF tool that fails to load shows the banner", async () => {
    render(<NewVersionBanner />);
    expect(noticeStaleBuild(new Error("other"))).toBe(false);
    act(() => { expect(noticeStaleBuild(missingFile())).toBe(true); });
    expect(screen.getByRole("alert")).toHaveTextContent("New version available");
  });

  it("a page that loads works as before", async () => {
    const Page = lazyPage(() => Promise.resolve({ default: () => <p>Invoices page</p> }));
    show(Page);
    expect(await screen.findByText("Invoices page")).toBeInTheDocument();
  });
});
