// The monthly report for a client: tasks done, posts published, hours by task and
// total hours, with our logo. It is made only from visibleClientReport(), which holds
// no cost, rate, profit, internal notes or other clients. Load with import().
import { jsPDF } from "jspdf";
import { formatDate, formatDuration } from "@/lib/format";
import { PDF_FONT, drawLogo, drawText, usePdfFont } from "@/lib/pdfAssets";

const LEFT = 15;
const RIGHT = 195;
const LINE = 5;
const BOTTOM = 280;
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export const monthTitle = (month) => `${MONTHS[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;
const PLATFORMS = { instagram_post: "Instagram post", instagram_reel: "Instagram reel", instagram_story: "Instagram story", facebook: "Facebook", linkedin: "LinkedIn", youtube: "YouTube", twitter: "X", google_business: "Google Business" };
export const platformLabel = (value) => PLATFORMS[value] || String(value || "").replaceAll("_", " ");

/**
 * @param {ReturnType<import("./timeReports").visibleClientReport>} report
 * @param {{ agency: { name: string }, logo?: object, doc?: jsPDF }} options
 */
export function buildClientReportPdf(report, { agency, logo = null, doc: given }) {
  const doc = usePdfFont(given || new jsPDF());
  const bold = (on) => doc.setFont(PDF_FONT, on ? "bold" : "normal");
  const logoHeight = drawLogo(doc, logo, LEFT, 12);
  let y = logoHeight ? 12 + logoHeight + 7 : 20;
  bold(true); doc.setFontSize(13); drawText(doc, agency.name || "", LEFT, y, { bold: true }); bold(false);
  doc.setFontSize(15); bold(true); doc.text("WORK REPORT", RIGHT, 20, { align: "right" }); bold(false);
  doc.setFontSize(10);
  drawText(doc, report.clientName, RIGHT, 27, { align: "right", maxWidth: 90 });
  doc.text(monthTitle(report.month), RIGHT, 33, { align: "right" });
  y = Math.max(y, 33) + 12;

  const room = (needed) => { if (y + needed > BOTTOM) { doc.addPage(); y = 20; } };
  const heading = (text) => { room(16); bold(true); doc.setFontSize(11.5); doc.text(text, LEFT, y); bold(false); y += 7; doc.setFontSize(9.5); };
  const row = (left, middle, right) => {
    room(LINE + 1);
    if (left) doc.text(left, LEFT, y);
    drawText(doc, middle, LEFT + 28, y, { maxWidth: right ? 110 : 150 });
    if (right) drawText(doc, right, RIGHT, y, { align: "right", maxWidth: 40 });
    y += LINE + 1;
  };

  heading(`Tasks done (${report.tasksDone.length})`);
  if (!report.tasksDone.length) row("", "No tasks finished this month.");
  report.tasksDone.forEach((task) => row(formatDate(task.date), task.title, task.staff || ""));
  y += 4;

  heading(`Posts published (${report.posts.length})`);
  if (!report.posts.length) row("", "No posts published this month.");
  report.posts.forEach((post) => row(formatDate(post.date), post.title, platformLabel(post.platform)));
  y += 4;

  heading("Hours by task");
  if (!report.hours.length) row("", "No time recorded this month.");
  report.hours.forEach((line) => row(formatDuration(line.minutes), line.title, line.staff || ""));
  room(12);
  doc.setLineWidth(0.3); doc.line(LEFT, y - 2, RIGHT, y - 2);
  bold(true); doc.setFontSize(10.5);
  doc.text(`Total hours: ${formatDuration(report.totalMinutes)}`, LEFT, y + 4);
  bold(false);

  const pages = doc.getNumberOfPages();
  for (let page = 1; page <= pages; page += 1) {
    doc.setPage(page);
    doc.setFontSize(8);
    doc.text(`Page ${page} of ${pages}`, RIGHT, 290, { align: "right" });
  }
  return doc;
}
