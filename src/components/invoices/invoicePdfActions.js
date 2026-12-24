// The saved invoice's PDF, for the Invoices list: download it, or open it in the
// browser's print window. Both make the same PDF.
import { privateSettingsService } from "@/lib/privateSettingsService";
import { noticeStaleBuild } from "@/lib/staleBuild";

export const POPUP_BLOCKED = "Your browser blocked the print window. Allow pop-ups for this site, then try Print again, or use Export as PDF.";

async function makePdf(inv, client, state, toast) {
  // Loaded only now: jsPDF and the embedded font are large.
  const [{ buildInvoicePdf, agencyDetails }, { loadLogo }] = await Promise.all([import("@/lib/invoicePdf"), import("@/lib/pdfAssets")]);
  const agency = agencyDetails();
  // Bank details are admin-only, so they are read only when a PDF is made.
  const [logo, bank] = await Promise.all([
    loadLogo(agency.logoUrl),
    privateSettingsService.load().then((result) => result.bank).catch((error) => {
      console.error("Bank details load failed:", error);
      toast({ title: "Bank details left out", description: "They could not be loaded, so the PDF was made without them." });
      return null;
    }),
  ]);
  if (agency.logoUrl && !logo) toast({ title: "Logo left out", description: "The logo could not be loaded, so the PDF was made without it." });
  return buildInvoicePdf(inv, client, agency, { logo, bank, payments: { received: state.received, tds: state.tds } });
}

const fileName = (inv) => `${(inv.invoice_number || "draft-invoice").replace(/[^A-Za-z0-9-]+/g, "-")}.pdf`;

const failed = (toast, error) => {
  console.error("Invoice PDF error:", error);
  if (noticeStaleBuild(error)) return;
  toast({ title: "Could not make the PDF", description: error?.message || "Please try again.", variant: "destructive" });
};

export async function downloadInvoicePdf(inv, client, state, toast) {
  try {
    (await makePdf(inv, client, state, toast)).save(fileName(inv));
  } catch (error) {
    failed(toast, error);
  }
}

/**
 * Open the PDF in a new window and start printing. The window is opened at
 * once (while the click still counts), so a blocked pop-up is noticed straight
 * away and said clearly.
 */
export async function printInvoicePdf(inv, client, state, toast) {
  const printWindow = window.open("", "_blank");
  if (!printWindow) {
    toast({ title: "Print window blocked", description: POPUP_BLOCKED, variant: "destructive" });
    return false;
  }
  try {
    printWindow.document.title = `Preparing ${inv.invoice_number || "invoice"}…`;
    const doc = await makePdf(inv, client, state, toast);
    doc.autoPrint();
    printWindow.location.href = doc.output("bloburl");
    return true;
  } catch (error) {
    printWindow.close();
    failed(toast, error);
    return false;
  }
}
