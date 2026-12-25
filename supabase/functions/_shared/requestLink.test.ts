import { describe, it, expect, beforeEach } from "vitest";
import {
  LIMIT_REACHED, MAX_FILE_BYTES, NOTHING_TO_SEND, NOT_WORKING, TOO_BIG, TOO_MANY, WRONG_TYPE,
  detectFileType, handleRequestLink, safeFileName, titleFromMessage, type Deps,
} from "./requestLink";
import { titleFromMessage as appTitle } from "../../../src/lib/requestTitle.js";

const CODE_A = "a".repeat(64);
const CODE_B = "b".repeat(64);
const OLD_CODE = "c".repeat(64);
const OFF_CODE = "d".repeat(64);
const SESSION = "11111111-2222-4333-8444-555555555555";

const bytes = (...parts: (number[] | string)[]) => new Uint8Array(parts.flatMap((part) => (typeof part === "string" ? [...part].map((ch) => ch.charCodeAt(0)) : part)));
const JPEG = bytes([0xff, 0xd8, 0xff, 0xe0], "rest of a photo");
const PDF = bytes("%PDF-1.7 rest");
const M4A = bytes([0, 0, 0, 0x20], "ftypM4A ", "rest");
const WEBM = bytes([0x1a, 0x45, 0xdf, 0xa3], "rest");
const SVG = bytes('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
const HTML = bytes("<!DOCTYPE html><html>");
const EXE = bytes("MZ\x90\x00 program");

// A fake database and storage that behave like the migration's functions.
let db: {
  links: Record<string, { client: string; enabled: boolean }>;
  sessions: Record<string, { client: string; job: string; files: number; finished: boolean }>;
  sentHour: Record<string, number>;
  requests: { client: string; job: string; title: string; message: string; files: unknown[] }[];
  stored: Record<string, { size: number; mimetype: string }>;
  calls: { name: string; args: Record<string, unknown> }[];
  stale: string[];
  removed: string[];
};

function deps(): Deps {
  const client = (code: unknown) => {
    const link = db.links[String(code)];
    return link?.enabled ? link.client : null;
  };
  return {
    rpc: async (name, args) => {
      db.calls.push({ name, args });
      const owner = client(args.link_code);
      const session = db.sessions[String(args.target_session)];
      const usable = session && owner && session.client === owner && !session.finished ? session : null;
      switch (name) {
        case "request_link_info":
          return { data: [{ valid: Boolean(owner), agency_name: "Pumpkin Media", logo_url: "https://x/logo.png" }], error: null };
        case "request_link_take_stale_sessions": {
          const taken = db.stale.splice(0, 20);
          return { data: taken, error: null };
        }
        case "request_link_start":
          if (!owner) return { data: [{ session_id: null, job_id: null, error: "invalid" }], error: null };
          if ((db.sentHour[owner] || 0) >= 10) return { data: [{ session_id: null, job_id: null, error: "limit" }], error: null };
          db.sessions[SESSION] = { client: owner, job: `job-for-${owner}`, files: 0, finished: false };
          return { data: [{ session_id: SESSION, job_id: `job-for-${owner}`, error: null }], error: null };
        case "request_link_session_job":
          return { data: usable ? usable.job : null, error: null };
        case "request_link_file_slot":
          if (!usable || usable.files >= 10) return { data: null, error: null };
          usable.files += 1;
          return { data: usable.job, error: null };
        case "request_link_finish":
          if (!usable) return { data: "invalid", error: null };
          if ((db.sentHour[owner as string] || 0) >= 10) return { data: "limit", error: null };
          usable.finished = true;
          db.sentHour[owner as string] = (db.sentHour[owner as string] || 0) + 1;
          db.requests.push({ client: owner as string, job: usable.job, title: String(args.title), message: String(args.message), files: args.files as unknown[] });
          return { data: null, error: null };
        default:
          throw new Error(`unexpected ${name}`);
      }
    },
    upload: async (path, data, contentType) => {
      db.stored[path] = { size: data.length, mimetype: contentType };
      return { error: null };
    },
    list: async (folder) => ({
      data: Object.entries(db.stored).filter(([key]) => key.startsWith(`${folder}/`)).map(([key, meta]) => ({ name: key.slice(folder.length + 1), metadata: meta })),
      error: null,
    }),
    remove: async (paths) => {
      for (const path of paths) { db.removed.push(path); delete db.stored[path]; }
      return {};
    },
    randomId: () => "abcdef12-0000-4000-8000-000000000000",
    now: () => 1767000000000,
  };
}

const run = (input: Parameters<typeof handleRequestLink>[0]) => handleRequestLink(input, deps());
const file = (data: Uint8Array, name: string, type = "") => ({ name, type, size: data.length, bytes: data });

beforeEach(() => {
  db = {
    links: { [CODE_A]: { client: "client-a", enabled: true }, [CODE_B]: { client: "client-b", enabled: true }, [OFF_CODE]: { client: "client-a", enabled: false } },
    sessions: {}, sentHour: {}, requests: [], stored: {}, calls: [], stale: [], removed: [],
  };
});

describe("request link: it can only send", () => {
  it("info returns only valid, agency name and logo; nothing about the client, jobs, prices or files", async () => {
    const answer = await run({ action: "info", code: CODE_A });
    expect(answer).toEqual({ status: 200, body: { valid: true, agency_name: "Pumpkin Media", logo_url: "https://x/logo.png" } });
  });

  it("there is no action that reads: anything other than info, start, file or send is refused", async () => {
    for (const action of ["list", "jobs", "get", "read", "files", ""]) {
      expect(await run({ action, code: CODE_A, session_id: SESSION })).toEqual({ status: 404, body: { error: NOT_WORKING } });
    }
  });

  it("a wrong, old or turned-off link gets the same answer, with no clue which", async () => {
    const answers = [];
    for (const code of ["not-a-code", "e".repeat(64), OLD_CODE, OFF_CODE]) {
      expect(await run({ action: "info", code })).toEqual({ status: 200, body: { valid: false } });
      answers.push(await run({ action: "start", code }));
    }
    expect(new Set(answers.map((answer) => JSON.stringify(answer))).size).toBe(1);
    expect(answers[0]).toEqual({ status: 404, body: { error: NOT_WORKING } });
  });

  it("after Make new link, the old code stops working mid-way: its upload can't finish", async () => {
    const started = await run({ action: "start", code: CODE_A });
    expect(started.status).toBe(200);
    db.links[OLD_CODE] = db.links[CODE_A];
    delete db.links[CODE_A];
    const NEW_CODE = "f".repeat(64);
    db.links[NEW_CODE] = { client: "client-a", enabled: true };
    expect(await run({ action: "send", code: CODE_A, session_id: SESSION, message: "Hi" })).toEqual({ status: 404, body: { error: NOT_WORKING } });
    expect(db.requests).toEqual([]);
  });

  it("sends a submitted request for the link's own client, titled from the first words, ignoring any client id sent", async () => {
    await run({ action: "start", code: CODE_A });
    const sent = await run({ action: "send", code: CODE_A, session_id: SESSION, message: "Need a Diwali poster for Instagram and a story version by Friday please", client_id: "client-b" } as never);
    expect(sent).toEqual({ status: 200, body: { ok: true } });
    expect(db.requests).toEqual([expect.objectContaining({ client: "client-a", title: "Need a Diwali poster for Instagram and a…" })]);
    // The database is only ever given the code, never a client.
    expect(db.calls.every((call) => !("client_id" in call.args) && !("target_client_id" in call.args))).toBe(true);
  });

  it("a link cannot send for another client, even with that client's upload session", async () => {
    await run({ action: "start", code: CODE_A });
    expect(await run({ action: "file", code: CODE_B, session_id: SESSION, file: file(JPEG, "photo.jpg") })).toEqual({ status: 404, body: { error: NOT_WORKING } });
    expect(await run({ action: "send", code: CODE_B, session_id: SESSION, message: "Hi" })).toEqual({ status: 404, body: { error: NOT_WORKING } });
    expect(db.requests).toEqual([]);
  });

  it("an empty message with no files is refused", async () => {
    await run({ action: "start", code: CODE_A });
    expect(await run({ action: "send", code: CODE_A, session_id: SESSION, message: "  " })).toEqual({ status: 400, body: { error: NOTHING_TO_SEND } });
  });
});

describe("request link: files", () => {
  it("stores allowed files privately under the request, typed by their real content", async () => {
    await run({ action: "start", code: CODE_A });
    expect(await run({ action: "file", code: CODE_A, session_id: SESSION, file: file(JPEG, "Shop front!.png", "image/png") })).toEqual({ status: 200, body: { ok: true } });
    expect(await run({ action: "file", code: CODE_A, session_id: SESSION, voice_note: true, file: file(M4A, "recording", "audio/mp4") })).toEqual({ status: 200, body: { ok: true } });
    expect(Object.entries(db.stored)).toEqual([
      ["job-for-client-a/link/1767000000000-abcdef12-Shop_front.jpg", { size: JPEG.length, mimetype: "image/jpeg" }],
      ["job-for-client-a/link/1767000000000-abcdef12-voice-note.m4a", { size: M4A.length, mimetype: "audio/mp4" }],
    ]);
    await run({ action: "send", code: CODE_A, session_id: SESSION, message: "" });
    expect(db.requests[0].title).toBe("Voice note request");
    expect(db.requests[0].files).toEqual([
      expect.objectContaining({ name: "Shop_front.jpg", content_type: "image/jpeg", voice_note: false }),
      expect.objectContaining({ name: "voice-note.m4a", content_type: "audio/mp4", voice_note: true, key: "job-for-client-a/link/1767000000000-abcdef12-voice-note.m4a" }),
    ]);
  });

  it.each([
    ["an SVG named like a photo", SVG, "logo.jpg", "image/jpeg"],
    ["an HTML page", HTML, "page.pdf", "application/pdf"],
    ["a program", EXE, "invoice.pdf", "application/pdf"],
    ["a zip that is not an Office file", bytes([0x50, 0x4b, 0x03, 0x04], "x"), "files.zip", "application/zip"],
    ["a text file with binary inside", bytes("abc", [0], "def"), "notes.txt", "text/plain"],
  ])("refuses %s", async (_label, data, name, type) => {
    await run({ action: "start", code: CODE_A });
    expect(await run({ action: "file", code: CODE_A, session_id: SESSION, file: file(data, name, type) })).toEqual({ status: 415, body: { error: WRONG_TYPE } });
    expect(db.stored).toEqual({});
  });

  it("a voice note must really be audio", async () => {
    await run({ action: "start", code: CODE_A });
    expect(await run({ action: "file", code: CODE_A, session_id: SESSION, voice_note: true, file: file(PDF, "voice.webm", "audio/webm") })).toEqual({ status: 415, body: { error: WRONG_TYPE } });
  });

  it("refuses a file over 20 MB", async () => {
    await run({ action: "start", code: CODE_A });
    const big = { name: "big.pdf", type: "application/pdf", size: MAX_FILE_BYTES + 1, bytes: PDF };
    expect(await run({ action: "file", code: CODE_A, session_id: SESSION, file: big })).toEqual({ status: 413, body: { error: TOO_BIG } });
  });

  it("refuses an eleventh file", async () => {
    await run({ action: "start", code: CODE_A });
    for (let index = 0; index < 10; index += 1) {
      expect((await run({ action: "file", code: CODE_A, session_id: SESSION, file: file(PDF, `brief-${index}.pdf`) })).status).toBe(200);
    }
    expect(await run({ action: "file", code: CODE_A, session_id: SESSION, file: file(PDF, "brief-10.pdf") })).toEqual({ status: 400, body: { error: TOO_MANY } });
  });

  it("recognises the allowed types", () => {
    expect(detectFileType(PDF, "a.pdf")?.contentType).toBe("application/pdf");
    expect(detectFileType(WEBM, "voice", "audio/webm")?.contentType).toBe("audio/webm");
    expect(detectFileType(WEBM, "clip.webm", "video/webm")?.contentType).toBe("video/webm");
    expect(detectFileType(bytes([0, 0, 0, 0x18], "ftypheic"), "IMG_1.HEIC")?.contentType).toBe("image/heic");
    expect(detectFileType(bytes([0, 0, 0, 0x18], "ftypqt  "), "IMG_2.MOV")?.contentType).toBe("video/quicktime");
    expect(detectFileType(bytes([0, 0, 0, 0x18], "ftypisom"), "reel.mp4")?.contentType).toBe("video/mp4");
    expect(detectFileType(bytes("ID3", [3, 0]), "song.mp3")?.contentType).toBe("audio/mpeg");
    expect(detectFileType(bytes([0x50, 0x4b, 0x03, 0x04], "x"), "Quote.docx")?.kind).toBe("document");
    expect(detectFileType(bytes([0xd0, 0xcf, 0x11, 0xe0]), "Rates.xls")?.kind).toBe("document");
    expect(detectFileType(bytes("name,phone\nRavi,98470"), "list.csv")?.contentType).toBe("text/csv");
    expect(safeFileName("../../etc/passwd", "pdf")).toBe("etc_passwd.pdf");
  });
});

describe("request link: limits", () => {
  it("after 10 requests in an hour, the link says to try later", async () => {
    for (let index = 0; index < 10; index += 1) {
      await run({ action: "start", code: CODE_A });
      expect((await run({ action: "send", code: CODE_A, session_id: SESSION, message: `Job ${index}` })).status).toBe(200);
    }
    expect(await run({ action: "start", code: CODE_A })).toEqual({ status: 429, body: { error: LIMIT_REACHED } });
    // Another client's link is not affected.
    expect((await run({ action: "start", code: CODE_B })).status).toBe(200);
  });
});

describe("request link: clean-up of uploads never sent", () => {
  it("deletes the files of every session the database hands over, and the rest on the next start", async () => {
    // 25 stale sessions, each with a file. The database hands over 20 at a time.
    for (let index = 0; index < 25; index += 1) {
      db.stale.push(`stale-${index}`);
      db.stored[`stale-${index}/link/1-aaaaaaaa-photo.jpg`] = { size: 1, mimetype: "image/jpeg" };
    }
    await run({ action: "start", code: CODE_A });
    expect(db.removed).toHaveLength(20);
    expect(db.stale).toHaveLength(5);
    await run({ action: "start", code: CODE_A });
    expect(db.removed).toHaveLength(25);
    expect(Object.keys(db.stored).filter((key) => key.startsWith("stale-"))).toEqual([]);
  });

  it("a link whose client was deleted gets the same answer as a wrong link", async () => {
    // The database finds no client for it, as for any code it does not know.
    delete db.links[CODE_A];
    expect(await run({ action: "info", code: CODE_A })).toEqual({ status: 200, body: { valid: false } });
    expect(await run({ action: "start", code: CODE_A })).toEqual({ status: 404, body: { error: NOT_WORKING } });
  });
});

describe("request title", () => {
  it("is the first eight words, the same in the app and the server", () => {
    for (const [message, options] of [
      ["Need a Diwali poster for Instagram and a story version by Friday", {}],
      ["  Logo   change  ", {}],
      ["", { hasVoice: true }],
      ["", { hasFiles: true }],
      ["x".repeat(120), {}],
    ] as const) {
      expect(appTitle(message, options)).toBe(titleFromMessage(message, options));
    }
    expect(titleFromMessage("  Logo   change  ")).toBe("Logo change");
    expect(titleFromMessage("x".repeat(120))).toHaveLength(80);
  });
});
