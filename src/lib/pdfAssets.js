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

// Text the embedded font cannot print (Malayalam, Arabic, Devanagari and others): PDF
// fonts alone cannot join their letters correctly, so the browser draws such text and
// the PDF holds it as a picture. It looks right; it cannot be selected.
const PRINTABLE = /^[\u0000-\u024F\u1E00-\u1EFF\u2000-\u206F\u20A0-\u20CF\u2100-\u214F\u2190-\u21FF\u2212\u2022\u2026]*$/;
export const needsPicture = (text) => !PRINTABLE.test(String(text ?? ""));
const PT_MM = 0.3528;

/** A canvas to draw on, or null where there is none (as in tests). */
function canvasContext() {
  if (typeof document === "undefined") return null;
  try {
    const canvas = document.createElement("canvas");
    const context = canvas.getContext?.("2d");
    return context ? { canvas, context } : null;
  } catch {
    return null;
  }
}

/**
 * Draw text like doc.text(text, x, y, { align }), but as a picture when the font
 * cannot print it. maxWidth (mm) shrinks a picture that would not fit.
 * Returns true when it was drawn as a picture.
 */
export function drawText(doc, text, x, y, { align = "left", maxWidth = 0, bold = false } = {}) {
  const value = String(text ?? "");
  if (!needsPicture(value)) {
    doc.text(value, x, y, align === "right" ? { align: "right" } : undefined);
    return false;
  }
  const drawn = canvasContext();
  if (!drawn) { doc.text(value, x, y, align === "right" ? { align: "right" } : undefined); return false; }
  const size = doc.getFontSize();
  const scale = 4;
  const font = `${bold ? "bold " : ""}${size * scale}px "Noto Sans Malayalam", "Noto Sans", "Nirmala UI", "Kartika", system-ui, sans-serif`;
  const { canvas, context } = drawn;
  context.font = font;
  const widthPx = Math.ceil(context.measureText(value).width) + 2;
  const heightPx = Math.ceil(size * scale * 1.45);
  canvas.width = widthPx;
  canvas.height = heightPx;
  context.font = font;
  context.fillStyle = "#000000";
  context.textBaseline = "alphabetic";
  context.fillText(value, 1, Math.round(size * scale * 1.1));
  let width = (widthPx / scale) * PT_MM;
  let height = (heightPx / scale) * PT_MM;
  if (maxWidth && width > maxWidth) { height *= maxWidth / width; width = maxWidth; }
  const left = align === "right" ? x - width : x;
  try {
    doc.addImage(canvas.toDataURL("image/png"), "PNG", left, y - size * PT_MM * 1.1 * (height / ((heightPx / scale) * PT_MM)), width, height);
    return true;
  } catch {
    doc.text(value, x, y, align === "right" ? { align: "right" } : undefined);
    return false;
  }
}
