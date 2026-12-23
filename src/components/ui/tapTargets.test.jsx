import React from "react";
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { Button } from "./button";
import { Input } from "./input";
import { Checkbox } from "./checkbox";
import { Switch } from "./switch";
import userEvent from "@testing-library/user-event";
import ColorPicker from "@/components/branding/ColorPicker";
import { Select, SelectTrigger, SelectValue } from "./select";
import SummaryRow from "@/components/SummaryRow";

// jsdom has no layout, so these check the phone-only size classes are in place.
describe("phone tap targets (44px)", () => {
  it("buttons, inputs and selects are at least 44px tall below the md breakpoint", () => {
    render(<>
      <Button size="sm">Small</Button>
      <Button size="icon" aria-label="Icon" />
      <Input aria-label="Field" />
      <Select><SelectTrigger aria-label="Pick"><SelectValue /></SelectTrigger></Select>
    </>);
    expect(screen.getByRole("button", { name: "Small" })).toHaveClass("max-md:min-h-11");
    expect(screen.getByRole("button", { name: "Icon" })).toHaveClass("max-md:min-h-11", "max-md:min-w-11");
    expect(screen.getByRole("textbox", { name: "Field" })).toHaveClass("max-md:h-11");
    expect(screen.getByRole("combobox", { name: "Pick" })).toHaveClass("max-md:h-11");
  });

  it("checkboxes keep their look but get a 44px tap area on phones", () => {
    render(<Checkbox aria-label="Tick" />);
    expect(screen.getByRole("checkbox", { name: "Tick" })).toHaveClass("h-4", "w-4", "max-md:after:-inset-[14px]");
  });
});

describe("SummaryRow", () => {
  it("is one sideways-scrolling row on phones and a grid from sm up", () => {
    render(<SummaryRow label="Totals" focusable className="sm:grid-cols-4"><div>One</div><div>Two</div></SummaryRow>);
    const row = screen.getByRole("region", { name: "Totals" });
    expect(row).toHaveClass("flex", "overflow-x-auto", "sm:grid", "sm:grid-cols-4");
    expect(row).toHaveAttribute("tabindex", "0");
  });
});

describe("settings and branding tap targets (44px on phones)", () => {
  it("switches keep their look but get a 44px tap area", () => {
    render(<Switch aria-label="Toggle" />);
    expect(screen.getByRole("switch", { name: "Toggle" })).toHaveClass("h-6", "relative", "max-md:after:-inset-[10px]");
  });

  it("the colour picker's button, wheel and swatches are 44px on phones", async () => {
    const user = userEvent.setup();
    render(<ColorPicker label="Primary Color" value="#2fd16b" onChange={() => {}} />);
    const trigger = screen.getByRole("button", { name: "Pick color for Primary Color" });
    expect(trigger).toHaveClass("max-md:h-11");
    await user.click(trigger);
    expect(await screen.findByLabelText("Colour wheel")).toHaveClass("max-md:h-11", "max-md:w-11", "shrink-0");
    expect(screen.getByRole("button", { name: "Select colour #ef4444" })).toHaveClass("max-md:h-11", "max-md:w-11");
  });
});
