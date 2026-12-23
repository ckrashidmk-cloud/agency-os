import { describe, it, expect } from "vitest";
import { brandTextOnLight, contrastRatio, readableForeground, themeContrastIssues } from "./themeUtils";

const hslToRgb = (hsl) => {
  const [h, s, l] = hsl.split(" ").map((part) => parseFloat(part));
  const sat = s / 100; const light = l / 100;
  const k = (n) => (n + h / 30) % 12;
  const a = sat * Math.min(light, 1 - light);
  const f = (n) => light - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [f(0), f(8), f(4)];
};
const WHITE = [1, 1, 1];

describe("brand colour contrast", () => {
  it("puts dark text on a bright brand colour and white text on a dark one", () => {
    expect(readableForeground("#00CC33")).toBe("0 0% 7%");
    expect(readableForeground("#1E3A8A")).toBe("0 0% 100%");
  });

  it("darkens brand-coloured text just enough for 4.5:1 on white, keeping the hue", () => {
    for (const hex of ["#00CC33", "#F59E0B", "#3B82F6", "#1E3A8A"]) {
      const tone = brandTextOnLight(hex);
      expect(contrastRatio(hslToRgb(tone), WHITE)).toBeGreaterThanOrEqual(4.5);
    }
    expect(brandTextOnLight("#00CC33").startsWith("135 100%")).toBe(true);
    // Already dark enough: unchanged.
    expect(brandTextOnLight("#1E3A8A")).toBe("224 64% 33%");
  });
});


describe("theme contrast check", () => {
  const readable = { theme_mode: "dark", primary_hex: "#2fd16b", secondary_hex: "#111111", accent_hex: "#2a2a2a", text_hex: "#f5f5f5", sidebar_text_hex: "#e5e5e5" };

  it("finds nothing wrong with a readable theme", () => {
    expect(themeContrastIssues(readable)).toEqual([]);
  });

  it("names each pair that is hard to read, with its ratio", () => {
    const issues = themeContrastIssues({ ...readable, sidebar_text_hex: "#333333", accent_hex: "#d4d4d4" });
    expect(issues.map((issue) => issue.label)).toEqual(expect.arrayContaining(["Sidebar text", "Text on labels"]));
    expect(issues.every((issue) => issue.ratio < 4.5)).toBe(true);
  });

  it("checks light mode against the secondary colour as the page background", () => {
    const light = { theme_mode: "light", primary_hex: "#2fd16b", secondary_hex: "#ffffff", accent_hex: "#f1f1f1", text_hex: "#bbbbbb", sidebar_text_hex: "#111111" };
    expect(themeContrastIssues(light).map((issue) => issue.label)).toEqual(expect.arrayContaining(["Text on the page", "Text on cards"]));
  });
});
