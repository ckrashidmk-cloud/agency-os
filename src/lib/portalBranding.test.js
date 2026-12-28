import { describe, it, expect, vi } from "vitest";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabaseClient", () => ({ requireSupabase: () => ({ rpc }) }));
vi.mock("@/lib/dataClient", () => ({ db: { entities: {} } }));

import { loadPortalBranding } from "./workspaceSettingsService";
import { applyPortalBrand, clearPortalBrand } from "./themeUtils";

describe("portal branding", () => {
  it("keeps only the name, logo and colours, even if the answer had more", async () => {
    rpc.mockResolvedValue({ data: { workspace_name: " Pumpkin ", logo_url: "https://cdn/logo.png", primary_hex: "#e8590c", secondary_hex: "red", bank_account: "123", gstin: "32AAA", agency_email: "a@b.c" }, error: null });
    expect(await loadPortalBranding()).toEqual({ workspace_name: "Pumpkin", logo_url: "https://cdn/logo.png", primary_hex: "#e8590c" });
    expect(rpc).toHaveBeenCalledWith("portal_branding");
  });

  it("drops a logo that is not https", async () => {
    rpc.mockResolvedValue({ data: { logo_url: "javascript:alert(1)" }, error: null });
    expect(await loadPortalBranding()).toEqual({});
  });

  it("text on any brand colour stays readable", () => {
    applyPortalBrand({ primary_hex: "#fde047", secondary_hex: "#111111", accent_hex: "#ffffff" });
    const style = document.documentElement.style;
    // Yellow and white get dark text, near-black gets light text.
    expect(style.getPropertyValue("--primary-foreground")).not.toBe(style.getPropertyValue("--secondary-foreground"));
    expect(style.getPropertyValue("--accent-foreground")).toBe(style.getPropertyValue("--primary-foreground"));
    clearPortalBrand();
    expect(style.getPropertyValue("--primary")).toBe("");
  });
});
