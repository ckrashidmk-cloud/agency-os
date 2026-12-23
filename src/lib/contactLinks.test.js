import { describe, it, expect } from "vitest";
import { mailHref, phoneHref, websiteHref, websiteLabel, whatsappHref } from "./contactLinks";

describe("contact links", () => {
  it("builds mailto, tel and wa.me links", () => {
    expect(mailHref(" asha@example.com ")).toBe("mailto:asha@example.com");
    expect(mailHref("not an email")).toBe("");
    expect(phoneHref("+91 98470 12345")).toBe("tel:+919847012345");
    expect(phoneHref("0471-2345678")).toBe("tel:04712345678");
    expect(phoneHref("12")).toBe("");
    expect(whatsappHref("+971 50 123 4567")).toBe("https://wa.me/971501234567");
    expect(whatsappHref("0091 98470 12345")).toBe("https://wa.me/919847012345");
    expect(whatsappHref("123")).toBe("");
  });

  it("adds https:// to websites and refuses other schemes", () => {
    expect(websiteHref("pumpk.media")).toBe("https://pumpk.media/");
    expect(websiteHref("http://example.com/about")).toBe("http://example.com/about");
    expect(websiteHref("javascript:alert(1)")).toBe("");
    expect(websiteHref("")).toBe("");
    expect(websiteLabel("https://pumpk.media/")).toBe("pumpk.media");
  });
});
