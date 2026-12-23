import React from "react";
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import TechnicalDetails from "./TechnicalDetails";

describe("Technical details", () => {
  it("is closed by default for admins", () => {
    const { container } = render(<TechnicalDetails><p>Supabase Edge Function</p></TechnicalDetails>);
    expect(screen.getByText("Technical details")).toBeInTheDocument();
    expect(container.querySelector("details").open).toBe(false);
  });

  it("is not shown to staff", () => {
    const { container } = render(<TechnicalDetails isAdmin={false}><p>Supabase Edge Function</p></TechnicalDetails>);
    expect(container).toBeEmptyDOMElement();
  });
});
