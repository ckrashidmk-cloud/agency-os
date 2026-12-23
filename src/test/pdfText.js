import { jsPDF } from "jspdf";

/** Every string a PDF builder writes, in order. The builder must accept the `doc` it is given. */
export function recordText(build) {
  const doc = new jsPDF();
  const texts = [];
  const original = doc.text.bind(doc);
  doc.text = (text, ...rest) => { [].concat(text).forEach((line) => texts.push(String(line))); return original(text, ...rest); };
  build(doc);
  return texts;
}

/** The embedded font writes text as glyph codes; its ToUnicode map lists each character used. */
export const usesCharacter = (pdf, char) => pdf.toLowerCase().includes(`<${char.codePointAt(0).toString(16).padStart(4, "0")}>`);
