// Fonts and images for jsPDF. jsPDF's built-in fonts have no ₹, so PDFs embed
// Noto Sans (SIL Open Font License, see src/assets/fonts/OFL.txt), cut down to
// Latin text and currency symbols. This module is loaded only when a PDF is made.
import regularUrl from "@/assets/fonts/NotoSans-Regular.ttf?inline";
import boldUrl from "@/assets/fonts/NotoSans-Bold.ttf?inline";

export const PDF_FONT = "NotoSans";

const base64Of = (dataUrl) => String(dataUrl).slice(String(dataUrl).indexOf(",") + 1);

/** Add Noto Sans (normal and bold) to a jsPDF document and select it. */
export function usePdfFont(doc) {
  doc.addFileToVFS("NotoSans-Regular.ttf", base64Of(regularUrl));
  doc.addFont("NotoSans-Regular.ttf", PDF_FONT, "normal");
  doc.addFileToVFS("NotoSans-Bold.ttf", base64Of(boldUrl));
  doc.addFont("NotoSans-Bold.ttf", PDF_FONT, "bold");
  doc.setFont(PDF_FONT, "normal");
  return doc;
}

/**
 * The logo as { dataUrl, format, width, height } for doc.addImage, or null when it
 * cannot be loaded (no logo, blocked by its host, or not an image). Never throws.
 */
export async function loadLogo(url, { fetchImpl = globalThis.fetch, timeoutMs = 8000 } = {}) {
  if (!url || !fetchImpl) return null;
  try {
    const controller = typeof AbortController === "undefined" ? null : new AbortController();
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    let blob;
    try {
      const response = await fetchImpl(url, controller ? { signal: controller.signal } : undefined);
      if (!response.ok) return null;
      blob = await response.blob();
    } finally {
      if (timer) clearTimeout(timer);
    }
    const format = /png/i.test(blob.type) ? "PNG" : /jpe?g/i.test(blob.type) ? "JPEG" : null;
    if (!format) return null;
    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
    const size = await new Promise((resolve) => {
      if (typeof Image === "undefined") return resolve({ width: 1, height: 1 });
      const image = new Image();
      image.onload = () => resolve({ width: image.naturalWidth || 1, height: image.naturalHeight || 1 });
      image.onerror = () => resolve({ width: 1, height: 1 });
      image.src = dataUrl;
    });
    return { dataUrl, format, ...size };
  } catch {
    return null;
  }
}

/** Draw the logo inside a box at (x, y), keeping its shape. Returns the height used. */
export function drawLogo(doc, logo, x, y, maxWidth = 40, maxHeight = 18) {
  if (!logo) return 0;
  const scale = Math.min(maxWidth / logo.width, maxHeight / logo.height);
  const width = logo.width * scale;
  const height = logo.height * scale;
  try {
    doc.addImage(logo.dataUrl, logo.format, x, y, width, height);
    return height;
  } catch {
    return 0;
  }
}
