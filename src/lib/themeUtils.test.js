import { describe, it, expect } from "vitest";
import { brandTextOnLight, contrastRatio, readableForeground } from "./themeUtils";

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
