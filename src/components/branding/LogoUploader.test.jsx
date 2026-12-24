import React from "react";
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const mocks = vi.hoisted(() => ({ upload: vi.fn() }));
vi.mock("@/lib/dataClient", () => ({ db: { integrations: { Core: { UploadFile: mocks.upload } } } }));

import LogoUploader from "./LogoUploader";

describe("image uploader", () => {
  it("shows the best size and file type, and an Upload button when empty", () => {
    render(<LogoUploader label="Main Logo" value="" onChange={vi.fn()} hint="Best: PNG or SVG, at least 400 × 120 px." accept="image/png,image/svg+xml" />);
    expect(screen.getByText("Best: PNG or SVG, at least 400 × 120 px.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Upload Main Logo", description: /Best: PNG/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Remove Main Logo" })).not.toBeInTheDocument();
    expect(document.querySelector('input[type="file"]')).toHaveAttribute("accept", "image/png,image/svg+xml");
  });

  it("has visible Replace and Remove buttons once an image is set", async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    render(<LogoUploader label="Main Logo" value="https://cdn.example/logo.png" onChange={onChange} />);
    expect(screen.getAllByRole("button", { name: "Replace Main Logo" }).length).toBeGreaterThan(0);
    await user.click(screen.getByRole("button", { name: "Remove Main Logo" }));
    expect(onChange).toHaveBeenCalledWith("");
  });

  it("uploads a chosen file and reports failures", async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    mocks.upload.mockResolvedValueOnce({ file_url: "https://cdn.example/new.png" }).mockRejectedValueOnce(new Error("offline"));
    render(<LogoUploader label="Favicon" value="" onChange={onChange} />);
    const input = document.querySelector('input[type="file"]');
    await user.upload(input, new File(["x"], "icon.png", { type: "image/png" }));
    expect(onChange).toHaveBeenCalledWith("https://cdn.example/new.png");
    await user.upload(input, new File(["x"], "icon.png", { type: "image/png" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Upload failed");
  });

  it("branding images go to the public bucket; a client logo goes to that client's private folder", async () => {
    const user = userEvent.setup();
    mocks.upload.mockResolvedValue({ file_url: "x" });
    const { rerender } = render(<LogoUploader label="Main Logo" value="" onChange={vi.fn()} />);
    const file = new File(["x"], "logo.png", { type: "image/png" });
    await user.upload(document.querySelector('input[type="file"]'), file);
    expect(mocks.upload).toHaveBeenLastCalledWith(file, { branding: true });
    rerender(<LogoUploader label="Client logo" value="" onChange={vi.fn()} target={{ entity: "Client", recordId: "c1" }} />);
    await user.upload(document.querySelector('input[type="file"]'), file);
    expect(mocks.upload).toHaveBeenLastCalledWith(file, { entity: "Client", recordId: "c1" });
  });
});
