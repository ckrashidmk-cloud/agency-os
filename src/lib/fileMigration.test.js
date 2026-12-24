import { describe, it, expect, vi, beforeEach } from "vitest";

const OLD = (path) => `https://x.supabase.co/storage/v1/object/public/agency-assets/${path}`;
const U = "1b2c3d4e-0000-4000-8000-000000000000";
const mocks = vi.hoisted(() => ({ store: {}, copies: [], existing: new Set(), missingOriginals: new Set(), rpc: vi.fn(), signedMissing: new Set() }));

vi.mock("@/lib/supabaseClient", () => ({
  requireSupabase: () => ({
    rpc: (...args) => mocks.rpc(...args),
    storage: {
      from: (bucket) => ({
        copy: async (from, to, { destinationBucket }) => {
          if (mocks.missingOriginals.has(from)) return { error: { message: "Object not found" } };
          const key = `${destinationBucket}/${to}`;
          if (mocks.existing.has(key)) return { error: { message: "The resource already exists", statusCode: "409" } };
          mocks.existing.add(key);
          mocks.copies.push({ bucket, from, to: key });
          return { data: { path: to }, error: null };
        },
        getPublicUrl: (path) => ({ data: { publicUrl: `https://x.supabase.co/storage/v1/object/public/${bucket}/${path}` } }),
        createSignedUrls: async (paths) => ({ data: paths.map((path) => (mocks.signedMissing.has(path) ? { path, error: "Not found", signedUrl: null } : { path, error: null, signedUrl: `https://signed/${path}` })), error: null }),
      }),
    },
  }),
}));
vi.mock("@/lib/dataClient", () => {
  const entity = (name) => ({
    get: async (id) => mocks.store[`${name}:${id}`] || null,
    update: async (id, patch) => { mocks.store[`${name}:${id}`] = { ...mocks.store[`${name}:${id}`], ...patch }; return mocks.store[`${name}:${id}`]; },
  });
  return { db: { entities: new Proxy({}, { get: (_t, name) => entity(String(name)) }) } };
});

import { checkFiles, countByKind, destinationFor, findOldFiles, moveOldFiles } from "./fileMigration";

const lists = () => ({
  tasks: Object.values(mocks.store).filter((r) => r._e === "Task"),
  mediaAssets: Object.values(mocks.store).filter((r) => r._e === "MediaAsset"),
  clients: Object.values(mocks.store).filter((r) => r._e === "Client"),
  users: Object.values(mocks.store).filter((r) => r._e === "User"),
  expenses: Object.values(mocks.store).filter((r) => r._e === "Expense"),
  posts: Object.values(mocks.store).filter((r) => r._e === "SocialPost"),
  settings: mocks.store["WorkspaceSettings:ws"],
  accounts: mocks.accounts,
});

beforeEach(() => {
  mocks.copies = [];
  mocks.existing = new Set();
  mocks.missingOriginals = new Set();
  mocks.signedMissing = new Set();
  mocks.rpc.mockReset();
  mocks.rpc.mockImplementation(async (_name, { target_user_id, photo_reference }) => {
    mocks.accounts = mocks.accounts.map((a) => (a.user_id === target_user_id ? { ...a, avatar_url: photo_reference } : a));
    // As the database trigger sync_user_account_profile does: the User record follows.
    if (mocks.store[`User:${target_user_id}`]) mocks.store[`User:${target_user_id}`].profile_photo_url = photo_reference;
    return { error: null };
  });
  mocks.accounts = [{ user_id: "u5", display_name: "Anu", avatar_url: `${OLD(`${U}/profile/me.png`)}?updated=9` }];
  mocks.store = {
    "Task:t1": { _e: "Task", id: "t1", attachments_json: JSON.stringify([{ name: "Brief", url: OLD(`${U}/a-brief.pdf`) }, { name: "Link", url: "https://drive.example/x" }]) },
    "MediaAsset:m1": { _e: "MediaAsset", id: "m1", file_url: OLD(`${U}/b-post.jpg`), file_name: "post.jpg" },
    "Client:c1": { _e: "Client", id: "c1", company_name: "Kochi Foods", logo_url: OLD(`${U}/c-logo.png`) },
    "User:u5": { _e: "User", id: "u5", full_name: "Anu", profile_photo_url: `${OLD(`${U}/profile/me.png`)}?updated=9` },
    "User:u6": { _e: "User", id: "u6", full_name: "Deepa", profile_photo_url: OLD(`${U}/d-photo.png`) },
    "Expense:e1": { _e: "Expense", id: "e1", description: "Printer", receipt_file_uri: `${U}/e-receipt.pdf` },
    "SocialPost:p1": { _e: "SocialPost", id: "p1", title: "Diwali", cover_image_url: OLD(`${U}/f-cover.jpg`) },
    "WorkspaceSettings:ws": { _e: "WorkspaceSettings", id: "ws", logo_url: OLD(`${U}/g-logo.png`), favicon_url: "" },
  };
});

describe("finding old files", () => {
  it("lists each kind once; an account photo also shown on its User record is moved once", () => {
    const items = findOldFiles(lists());
    expect(countByKind(items)).toEqual([
      { kind: "account", label: "Account photos", count: 1 },
      { kind: "branding", label: "Branding images", count: 1 },
      { kind: "task", label: "Task attachments", count: 1 },
      { kind: "media", label: "Post media", count: 1 },
      { kind: "client", label: "Client logos", count: 1 },
      { kind: "staff", label: "Staff photos", count: 1 },
      { kind: "receipt", label: "Expense receipts", count: 1 },
      { kind: "typed", label: "Links typed into posts", count: 1 },
    ]);
    expect(items.find((item) => item.kind === "typed").movable).toBe(false);
  });

  it("copies go under each record (branding to the public bucket)", () => {
    const [account, branding, task] = findOldFiles(lists());
    expect(destinationFor(task, "admin")).toEqual({ bucket: "agency-files", path: "Task/t1/admin/legacy-a-brief.pdf" });
    expect(destinationFor(branding, "admin")).toEqual({ bucket: "agency-branding", path: "branding/legacy-g-logo.png" });
    expect(destinationFor(account, "admin")).toEqual({ bucket: "agency-files", path: "account/u5/admin/legacy-me.png" });
  });
});

describe("moving", () => {
  it("copies each file, points its record at the copy, keeps the old link, and never deletes an original", async () => {
    const before = mocks.store["Task:t1"].attachments_json;
    const { moved, failed } = await moveOldFiles(findOldFiles(lists()), { adminId: "admin" });
    expect(failed).toEqual([]);
    expect(moved).toBe(7);
    expect(mocks.copies.every((copy) => copy.bucket === "agency-assets")).toBe(true);
    const task = mocks.store["Task:t1"];
    expect(JSON.parse(task.attachments_json)).toEqual([{ name: "Brief", url: "storage:agency-files/Task/t1/admin/legacy-a-brief.pdf" }, { name: "Link", url: "https://drive.example/x" }]);
    expect(task.legacy_file_urls).toEqual({ "storage:agency-files/Task/t1/admin/legacy-a-brief.pdf": JSON.parse(before)[0].url });
    expect(mocks.store["Expense:e1"].receipt_file_uri).toBe("storage:agency-files/Expense/e1/admin/legacy-e-receipt.pdf");
    expect(mocks.store["WorkspaceSettings:ws"].logo_url).toBe("https://x.supabase.co/storage/v1/object/public/agency-branding/branding/legacy-g-logo.png");
    expect(mocks.rpc).toHaveBeenCalledWith("admin_set_account_photo", { target_user_id: "u5", photo_reference: "storage:agency-files/account/u5/admin/legacy-me.png" });
    // Only the typed cover link is left, for a person to replace.
    expect(findOldFiles(lists()).map((item) => item.kind)).toEqual(["typed"]);
  });

  it("running again is safe: copies already there are reused, and nothing changes twice", async () => {
    await moveOldFiles(findOldFiles(lists()), { adminId: "admin" });
    const after = JSON.stringify(mocks.store);
    // A copy made but whose record update did not happen: the next run finishes it.
    mocks.store["Client:c1"].logo_url = OLD(`${U}/c-logo.png`);
    const again = await moveOldFiles(findOldFiles(lists()), { adminId: "admin" });
    expect(again).toEqual({ moved: 1, failed: [] });
    expect(mocks.store["Client:c1"].logo_url).toBe("storage:agency-files/Client/c1/admin/legacy-c-logo.png");
    expect(JSON.parse(after)["Task:t1"]).toEqual(mocks.store["Task:t1"]);
  });

  it("a failed copy is listed and its record is left unchanged", async () => {
    mocks.missingOriginals.add(`${U}/c-logo.png`);
    const { moved, failed } = await moveOldFiles(findOldFiles(lists()), { adminId: "admin" });
    expect(moved).toBe(6);
    expect(failed).toEqual([expect.objectContaining({ message: "The original file is missing.", item: expect.objectContaining({ kind: "client" }) })]);
    expect(mocks.store["Client:c1"].logo_url).toBe(OLD(`${U}/c-logo.png`));
  });
});

describe("checking", () => {
  it("counts old links left and opens every new file; ready only when both are 0", async () => {
    await moveOldFiles(findOldFiles(lists()), { adminId: "admin" });
    delete mocks.store["SocialPost:p1"];
    expect(await checkFiles(lists())).toMatchObject({ oldLeft: 0, checked: 8, missing: [], ready: true });
    mocks.signedMissing.add("Client/c1/admin/legacy-c-logo.png");
    const check = await checkFiles(lists());
    expect(check).toMatchObject({ ready: false, missing: [expect.objectContaining({ kind: "client" })] });
  });

  it("is not ready while old links remain", async () => {
    expect(await checkFiles(lists())).toMatchObject({ oldLeft: 8, ready: false });
  });
});
