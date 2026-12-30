import React from "react";
import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import TestEnvironmentBar from "./TestEnvironmentBar";
import { LIVE_PROJECT_REF, isLiveProject, projectRef } from "@/lib/environment";

const LIVE = `https://${LIVE_PROJECT_REF}.supabase.co`;
const TEST = "https://abcdefghijklmnopqrst.supabase.co";

afterEach(() => { cleanup(); delete document.documentElement.dataset.environment; });

describe("which project the app uses", () => {
  it("reads the project ref from the Supabase address", () => {
    expect(projectRef(TEST)).toBe("abcdefghijklmnopqrst");
    expect(projectRef(`${TEST}/`)).toBe("abcdefghijklmnopqrst");
    expect(projectRef("")).toBe("");
    expect(projectRef("https://abcdefghijklmnopqrst.supabase.co.evil.example")).toBe("");
  });

  it("is live only for the live project", () => {
    expect(isLiveProject(LIVE)).toBe(true);
    expect(isLiveProject(TEST)).toBe(false);
    expect(isLiveProject("")).toBe(false);
  });
});

describe("the TEST bar", () => {
  it("shows on the test project, naming it, and makes room above the page", () => {
    render(<TestEnvironmentBar url={TEST} />);
    expect(screen.getByRole("note", { name: "Test copy" })).toHaveTextContent("TESTTest copy — sample data only, not the live app (project abcdefghijklmnopqrst)");
    expect(document.documentElement.dataset.environment).toBe("test");
  });

  it("shows when no database is connected (fails safe)", () => {
    render(<TestEnvironmentBar url="" />);
    expect(screen.getByRole("note", { name: "Test copy" })).toHaveTextContent("no database connected");
  });

  it("never shows on the live project", () => {
    render(<TestEnvironmentBar url={LIVE} />);
    expect(screen.queryByRole("note", { name: "Test copy" })).not.toBeInTheDocument();
    expect(document.documentElement.dataset.environment).toBeUndefined();
  });
});
