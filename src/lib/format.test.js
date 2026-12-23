import { describe, it, expect, afterEach } from "vitest";
import {
  currencyDisplay, currencyLabel, currencyName, currencyOptionLabel, currencySymbol,
  formatCurrency, formatCurrencyThousands,
} from "./format";

const setSettings = (settings) => { window.__AGENCY_OS_SETTINGS__ = settings; };
afterEach(() => { delete window.__AGENCY_OS_SETTINGS__; });

describe("currencySymbol", () => {
  it("uses the narrow symbol, or the code when there is none", () => {
    expect(currencySymbol("INR")).toBe("₹");
    expect(currencySymbol("USD")).toBe("$");
    expect(currencySymbol("EUR")).toBe("€");
    expect(currencySymbol("GBP")).toBe("£");
    expect(currencySymbol("AED")).toBe("AED");
  });

  it("falls back to the code for an unknown or invalid currency", () => {
    expect(currencySymbol("XYZ")).toBe("XYZ");
    expect(currencySymbol("not-a-code")).toBe("not-a-code");
    expect(currencySymbol("")).toBe("");
  });
});

describe("currency names and options", () => {
  it("names each currency as symbol, code and name", () => {
    expect(currencyName("INR")).toBe("Indian Rupee");
    expect(currencyOptionLabel("INR")).toBe("₹ INR - Indian Rupee");
    expect(currencyOptionLabel("USD")).toBe("$ USD - US Dollar");
    expect(currencyOptionLabel("AED")).toBe("AED - United Arab Emirates Dirham");
  });
});

describe("show currency as", () => {
  it("defaults to the symbol", () => {
    setSettings({ default_currency: "INR" });
    expect(currencyDisplay()).toBe("symbol");
    expect(currencyLabel()).toBe("₹");
    expect(formatCurrency(100000, undefined, { locale: "en-US" })).toBe("₹100,000.00");
  });

  it("can show the code instead", () => {
    setSettings({ default_currency: "INR", currency_display: "code" });
    expect(currencyLabel()).toBe("INR");
    expect(formatCurrency(100000, undefined, { locale: "en-US" })).toMatch(/^INR\s100,000\.00$/);
  });

  it("formats in a given currency without converting the amount", () => {
    setSettings({ default_currency: "INR" });
    expect(formatCurrency(2500, "GBP", { locale: "en-US" })).toBe("£2,500.00");
    expect(currencyLabel("GBP")).toBe("£");
  });

  it("formats chart axis amounts", () => {
    setSettings({ default_currency: "INR" });
    expect(formatCurrencyThousands(250000)).toBe("₹250k");
    setSettings({ default_currency: "AED" });
    expect(formatCurrencyThousands(250000)).toBe("AED 250k");
    setSettings({ default_currency: "USD", currency_display: "code" });
    expect(formatCurrencyThousands(250000)).toBe("USD 250k");
  });
});
