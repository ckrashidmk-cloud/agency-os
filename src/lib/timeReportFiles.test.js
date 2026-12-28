// The downloads: Excel files, the report PDF with durations, and the client report PDF.
import { describe, it, expect, beforeEach, vi } from "vitest";
import { buildXlsx, crc32, reportWorkbook } from "./xlsx";
import { buildReportPdf } from "./reportPdf";
import { buildClientReportPdf } from "./clientReportPdf";
import { drawText, needsPicture } from "./pdfAssets";
import { periodRange } from "./reports";
import { timeByClient, clientMonthReport, visibleClientReport } from "./timeReports";
import { recordText } from "@/test/pdfText";

beforeEach(() => { window.__AGENCY_OS_SETTINGS__ = { default_currency: "INR", timezone: "Asia/Kolkata" }; });

/** Read the files back out of a stored zip, checking each one's CRC. */
function unzip(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const files = {};
  let at = 0;
  while (view.getUint32(at, true) === 0x04034b50) {
    const crc = view.getUint32(at + 14, true);
    const size = view.getUint32(at + 18, true);
    const nameLength = view.getUint16(at + 26, true);
    const extra = view.getUint16(at + 28, true);
    const name = new TextDecoder().decode(bytes.slice(at + 30, at + 30 + nameLength));
    const data = bytes.slice(at + 30 + nameLength + extra, at + 30 + nameLength + extra + size);
    expect(crc32(data)).toBe(crc);
    files[name] = new TextDecoder().decode(data);
    at += 30 + nameLength + extra + size;
  }
  return files;
}

const ist = (day, time) => new Date(`${day}T${time}:00+05:30`).toISOString();
const range = periodRange("custom", { from: "2026-12-22", to: "2026-12-27" });
const DATA = {
  clients: [{ id: "c1", company_name: "=HYPERLINK(\"http://evil\")" }, { id: "c2", company_name: "കൊച്ചി ഫുഡ്സ് ₹" }],
  users: [{ id: "u1", full_name: "@Rashid", role: "admin", status: "active" }, { id: "u2", full_name: "അഭിജിത്ത്", role: "user", status: "active" }],
  tasks: [{ id: "t1", title: "+Poster", client_id: "c1" }, { id: "t2", title: "-Reel", client_id: "c2" }],
  projects: [],
  timeLogs: [
    { id: "l1", task_id: "t1", user_id: "u1", date: "2026-12-22", start_time: ist("2026-12-22", "09:00"), end_time: ist("2026-12-22", "12:59"), duration_minutes: 239, is_billable: true, entry_method: "timer" },
    { id: "l2", task_id: "t2", user_id: "u2", date: "2026-12-23", start_time: ist("2026-12-23", "10:00"), end_time: ist("2026-12-23", "13:53"), duration_minutes: 233, is_billable: true, entry_method: "timer", description: "=1+1" },
  ],
};

describe("Excel", () => {
  const report = timeByClient(DATA, range);
  const files = unzip(buildXlsx(reportWorkbook(report, range)));
  const sheet = files["xl/worksheets/sheet1.xml"];
  const entries = files["xl/worksheets/sheet2.xml"];

  it("is a workbook with a sheet for each section", () => {
    expect(Object.keys(files)).toEqual(expect.arrayContaining(["[Content_Types].xml", "xl/workbook.xml", "xl/styles.xml", "xl/worksheets/sheet1.xml", "xl/worksheets/sheet2.xml"]));
    expect(files["xl/workbook.xml"]).toContain('name="Hours by client"');
  });

  it("hours are real numbers: hours with two decimals and minutes, which add up", () => {
    // 3h 59m = 3.98 hours = 239 minutes; the total 7h 52m = 7.87 hours = 472 minutes.
    expect(sheet).toMatch(/<c r="[A-Z]+\d+" s="2"><v>3\.98<\/v><\/c><c r="[A-Z]+\d+" s="3"><v>239<\/v><\/c>/);
    expect(sheet).toMatch(/<v>7\.87<\/v><\/c><c r="[A-Z]+\d+" s="3"><v>472<\/v>/);
    expect(sheet).toContain("Total (hours)");
  });

  it("text starting with =, +, - or @ is text, never a formula", () => {
    expect(`${sheet}${entries}`).not.toContain("<f>");
    expect(sheet).toContain('t="inlineStr"><is><t xml:space="preserve">=HYPERLINK(&quot;http://evil&quot;)</t>');
    expect(entries).toContain(">=1+1</t>");
    expect(entries).toContain(">+Poster</t>");
    expect(entries).toContain(">-Reel</t>");
    expect(entries).toContain(">@Rashid</t>");
  });

  it("keeps Malayalam and the rupee sign as written", () => {
    expect(sheet).toContain("കൊച്ചി ഫുഡ്സ് ₹");
    expect(entries).toContain("അഭിജിത്ത്");
  });
});

describe("report PDF for time", () => {
  it("prints durations as hours and minutes, and has no currency line", () => {
    const report = timeByClient(DATA, range);
    const text = recordText((doc) => buildReportPdf(report, { agency: { name: "Pumpkin Media" }, range, doc }));
    expect(text).toEqual(expect.arrayContaining(["TIME BY CLIENT", "Hours by client", "3h 59m", "7h 52m"]));
    expect(text).not.toContain("Amounts in INR");
  });

  it("Malayalam is drawn as a picture where the browser can; the font alone cannot join its letters", () => {
    expect(needsPicture("Kochi Foods ₹1,000")).toBe(false);
    expect(needsPicture("കൊച്ചി")).toBe(true);
    const doc = { getFontSize: () => 10, text: vi.fn(), addImage: vi.fn() };
    const context = { measureText: () => ({ width: 200 }), fillText: vi.fn(), set font(_) {}, set fillStyle(_) {}, set textBaseline(_) {} };
    const create = document.createElement.bind(document);
    const spy = vi.spyOn(document, "createElement").mockImplementation((tag) => (tag === "canvas" ? { getContext: () => context, toDataURL: () => "data:image/png;base64,AA==", width: 0, height: 0 } : create(tag)));
    expect(drawText(doc, "കൊച്ചി", 10, 20)).toBe(true);
    expect(context.fillText).toHaveBeenCalledWith("കൊച്ചി", 1, expect.any(Number));
    expect(doc.addImage).toHaveBeenCalledWith("data:image/png;base64,AA==", "PNG", expect.any(Number), expect.any(Number), expect.any(Number), expect.any(Number));
    expect(doc.text).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});

describe("client report PDF", () => {
  const data = {
    ...DATA,
    tasks: [{ id: "t1", title: "Poster", client_id: "c2", assigned_to: "u2", status: "done", completed_at: ist("2026-12-24", "10:00"), description: "Internal: slow payer" }],
    timeLogs: [{ ...DATA.timeLogs[1], task_id: "t1" }],
    posts: [{ id: "p1", client_id: "c2", title: "Christmas offer", platform: "instagram_post", published_at: ist("2026-12-24", "18:00") }],
  };

  it("tasks done, posts published, hours by task and total; never cost, rate, profit, notes or staff names", () => {
    const report = visibleClientReport(clientMonthReport(data, "c2", "2026-12"));
    const text = recordText((doc) => buildClientReportPdf(report, { agency: { name: "Pumpkin Media" }, doc })).join("\n");
    expect(text).toMatch(/WORK REPORT/);
    expect(text).toMatch(/December 2026/);
    expect(text).toMatch(/Tasks done \(1\)/);
    expect(text).toMatch(/Posts published \(1\)/);
    expect(text).toMatch(/Christmas offer/);
    expect(text).toMatch(/Total hours: 3h 53m/);
    expect(text).not.toMatch(/cost|rate|profit|Internal|slow payer|₹\s?\d|അഭിജിത്ത്|Rashid/i);
  });

  it("staff names only when switched on", () => {
    const report = visibleClientReport(clientMonthReport(data, "c2", "2026-12", { showStaff: true }));
    const text = recordText((doc) => buildClientReportPdf(report, { agency: { name: "Pumpkin Media" }, doc })).join("\n");
    expect(text).toContain("അഭിജിത്ത്");
  });
});
