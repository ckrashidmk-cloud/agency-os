import { describe, it, expect } from "vitest";
import { escapeHtml, invitationEmailHtml, textToHtml, withoutLink } from "./invitationEmail";

const LINK = "https://kpx.supabase.co/auth/v1/verify?token=abc&type=invite&redirect_to=https://app.pumpk.media/portal/invite/accept";

describe("invitationEmailHtml", () => {
  it("has a real Accept invitation button and a short fallback link to the same address", () => {
    const html = invitationEmailHtml({ intro: "Hello Priya,", url: LINK, outro: "This invitation expires in 72 hours." });
    const escaped = LINK.replace(/&/g, "&amp;");
    const links = [...html.matchAll(/<a href="([^"]+)"[^>]*>([^<]+)<\/a>/g)];
    expect(links).toHaveLength(2);
    expect(links[0][1]).toBe(escaped);
    expect(links[0][2]).toBe("Accept invitation");
    expect(links[1][1]).toBe(escaped);
    expect(links[1][2]).toBe("Open your invitation here");
    expect(html).toContain("Button not working? <a ");
    expect(html.indexOf("Accept invitation")).toBeLessThan(html.indexOf("Button not working?"));
    expect(html).toContain("Hello Priya,");
    expect(html).toContain("This invitation expires in 72 hours.");
  });

  it("never prints the full URL as visible text", () => {
    const html = invitationEmailHtml({ intro: "Hello", url: LINK });
    const withoutHrefs = html.replace(/href="[^"]*"/g, "");
    expect(withoutHrefs).not.toContain("kpx.supabase.co");
    expect(withoutHrefs).not.toContain("token=");
    expect(withoutHrefs).not.toContain("https://");
  });

  it("escapes every value, including names and the link", () => {
    const html = invitationEmailHtml({
      intro: `Hello <script>alert(1)</script> "Raj" & 'co',`,
      url: `https://app.example.com/accept?a=1&b="><img src=x>`,
      outro: "<b>Acme</b>",
    });
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<b>Acme");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt; &quot;Raj&quot; &amp; &#39;co&#39;,");
    expect(html).toContain('href="https://app.example.com/accept?a=1&amp;b=&quot;&gt;&lt;img src=x&gt;"');
  });

  it("refuses links that are not http or https", () => {
    expect(() => invitationEmailHtml({ intro: "", url: "javascript:alert(1)" })).toThrow(/http or https/);
    expect(() => invitationEmailHtml({ intro: "", url: "not a link" })).toThrow(/not a valid URL/);
  });
});

describe("withoutLink", () => {
  it("removes the link from the default staff template, for the button to replace it", () => {
    const text = `Hello Jo, you have been invited to join Pumpkin. Accept your invitation: ${LINK}`;
    expect(withoutLink(text, LINK)).toBe("Hello Jo, you have been invited to join Pumpkin. Accept your invitation");
  });

  it("handles a link in the middle, on its own line, or not at all", () => {
    expect(withoutLink(`Click ${LINK} to join.`, LINK)).toBe("Click to join.");
    expect(withoutLink(`Welcome.\n${LINK}\nSee you soon.`, LINK)).toBe("Welcome.\n\nSee you soon.");
    expect(withoutLink("No link here.", LINK)).toBe("No link here.");
  });
});

describe("textToHtml and escapeHtml", () => {
  it("keeps paragraphs and line breaks", () => {
    expect(textToHtml("Hello,\n\nLine one\nLine two")).toBe('<p style="margin:0 0 16px">Hello,</p><p style="margin:0 0 16px">Line one<br>Line two</p>');
  });

  it("escapes the five HTML characters", () => {
    expect(escapeHtml(`<a href="x">&'`)).toBe("&lt;a href=&quot;x&quot;&gt;&amp;&#39;");
  });
});
