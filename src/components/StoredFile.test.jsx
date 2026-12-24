import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

const mocks = vi.hoisted(() => ({ signed: vi.fn() }));
vi.mock("@/lib/fileStorage", async (original) => ({ ...(await original()), signedUrl: (...args) => mocks.signed(...args) }));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

import { StoredFileLink, StoredImage } from "./StoredFile";

beforeEach(() => { mocks.signed.mockReset(); });

describe("stored files on screen", () => {
  it("a private image is shown through its signed link", async () => {
    mocks.signed.mockResolvedValue("https://signed/logo.png");
    render(<StoredImage src="storage:agency-files/Client/c1/u1/logo.png" alt="Kochi Foods logo" />);
    expect(await screen.findByRole("img", { name: "Kochi Foods logo" })).toHaveAttribute("src", "https://signed/logo.png");
  });

  it("an old public link is shown as it is, without signing", () => {
    render(<StoredImage src="https://x.supabase.co/storage/v1/object/public/agency-assets/u/a.png" alt="Old" />);
    expect(screen.getByRole("img", { name: "Old" })).toHaveAttribute("src", "https://x.supabase.co/storage/v1/object/public/agency-assets/u/a.png");
    expect(mocks.signed).not.toHaveBeenCalled();
  });

  it("a file you cannot open shows File not available, not a broken image", async () => {
    mocks.signed.mockImplementation(async () => { throw new Error("File not available"); });
    render(<StoredImage src="storage:agency-files/Client/c9/u2/logo.png" alt="Logo" />);
    expect(await screen.findByRole("img", { name: "File not available" })).toBeInTheDocument();
    await waitFor(() => expect(document.querySelector("img")).toBeNull());
  });

  it("a private file link never puts a lasting link in the page", () => {
    render(<StoredFileLink href="storage:agency-files/Task/t1/u1/brief.pdf">Brief</StoredFileLink>);
    expect(screen.getByRole("link", { name: "Brief" })).toHaveAttribute("href", "#");
  });
});
