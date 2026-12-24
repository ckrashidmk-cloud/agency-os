import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({ sign: vi.fn(), upload: vi.fn(), userId: "u1" }));
vi.mock("@/lib/supabaseClient", () => ({
  requireSupabase: () => ({
    auth: { getUser: async () => ({ data: { user: { id: mocks.userId } }, error: null }) },
    storage: {
      from: (bucket) => ({
        upload: (...args) => mocks.upload(bucket, ...args),
        createSignedUrl: (...args) => mocks.sign(bucket, ...args),
        getPublicUrl: (path) => ({ data: { publicUrl: `https://x.supabase.co/storage/v1/object/public/${bucket}/${path}` } }),
      }),
    },
  }),
}));

import { clearSignedUrlCache, fileRef, legacyPath, openStoredFile, privatePath, signedUrl, uploadBrandingImage, uploadPrivateFile } from "./fileStorage";

beforeEach(() => {
  clearSignedUrlCache();
  mocks.sign.mockReset();
  mocks.upload.mockReset();
  mocks.upload.mockResolvedValue({ error: null });
  mocks.sign.mockImplementation(async (_bucket, path, seconds) => ({ data: { signedUrl: `https://signed/${path}?for=${seconds}` }, error: null }));
});

describe("where files go", () => {
  it("a record's file goes under the record and the uploader, and the record stores a reference", async () => {
    const result = await uploadPrivateFile(new File(["x"], "My brief.pdf", { type: "application/pdf" }), { entity: "Task", recordId: "t1" });
    const [bucket, path, , options] = mocks.upload.mock.calls[0];
    expect(bucket).toBe("agency-files");
    expect(path).toMatch(/^Task\/t1\/u1\/[0-9a-f-]{36}-My_brief\.pdf$/);
    expect(options).toMatchObject({ upsert: false });
    expect(result.file_url).toBe(`storage:agency-files/${path}`);
  });

  it("refuses record types that are not private-file types, and records with no id yet", () => {
    expect(() => privatePath({ entity: "Invoice", recordId: "i1", userId: "u1", name: "a" })).toThrow(/cannot be stored/);
    expect(() => privatePath({ entity: "Task", recordId: "", userId: "u1", name: "a" })).toThrow(/Save the record/);
  });

  it("branding images go to the public branding bucket and store its public link", async () => {
    const url = await uploadBrandingImage(new File(["x"], "logo.png", { type: "image/png" }));
    expect(mocks.upload.mock.calls[0][0]).toBe("agency-branding");
    expect(url).toMatch(/^https:\/\/x\.supabase\.co\/storage\/v1\/object\/public\/agency-branding\/branding\//);
  });

  it("recognises old public links and bare old paths, and nothing else", () => {
    expect(legacyPath("https://x.supabase.co/storage/v1/object/public/agency-assets/1b2c3d4e-0000-4000-8000-000000000000/abc-logo.png?updated=1")).toBe("1b2c3d4e-0000-4000-8000-000000000000/abc-logo.png");
    expect(legacyPath("1b2c3d4e-0000-4000-8000-000000000000/receipt.pdf")).toBe("1b2c3d4e-0000-4000-8000-000000000000/receipt.pdf");
    expect(legacyPath("https://cdn.example.com/a.png")).toBeNull();
    expect(legacyPath(fileRef("Task/t1/u1/a.pdf"))).toBeNull();
    expect(legacyPath("")).toBeNull();
  });
});

describe("signed links", () => {
  it("references are signed for 1 hour on screen and cached; other links are left as they are", async () => {
    const ref = fileRef("Task/t1/u1/a.pdf");
    expect(await signedUrl(ref)).toBe("https://signed/Task/t1/u1/a.pdf?for=3600");
    await signedUrl(ref);
    expect(mocks.sign).toHaveBeenCalledTimes(1);
    expect(await signedUrl("https://x.supabase.co/storage/v1/object/public/agency-assets/u/a.png")).toBe("https://x.supabase.co/storage/v1/object/public/agency-assets/u/a.png");
    expect(await signedUrl("")).toBe("");
    expect(mocks.sign).toHaveBeenCalledTimes(1);
  });

  it("a link about to run out is renewed", async () => {
    const ref = fileRef("Task/t1/u1/a.pdf");
    let now = 0;
    await signedUrl(ref, { now: () => now });
    now = 3600_000 - 30_000; // 30 seconds left
    await signedUrl(ref, { now: () => now });
    expect(mocks.sign).toHaveBeenCalledTimes(2);
  });

  it("a file you may not open, or that is gone, says File not available", async () => {
    mocks.sign.mockResolvedValue({ data: null, error: { message: "Object not found" } });
    await expect(signedUrl(fileRef("Client/c9/u2/logo.png"))).rejects.toThrow("File not available");
  });

  it("opening a file uses a fresh 10-minute link in a new tab, and says so when pop-ups are blocked", async () => {
    const tab = { location: { href: "" }, close: vi.fn() };
    await openStoredFile(fileRef("Task/t1/u1/a.pdf"), { openWindow: () => tab });
    expect(tab.location.href).toBe("https://signed/Task/t1/u1/a.pdf?for=600");
    await expect(openStoredFile(fileRef("Task/t1/u1/a.pdf"), { openWindow: () => null })).rejects.toThrow(/blocked the new tab/);
  });
});
