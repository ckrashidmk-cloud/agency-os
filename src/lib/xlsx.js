// A small Excel (.xlsx) writer, with no library: a zip of a few XML files.
// Numbers are stored as real numbers (they add up in Excel). Every piece of text is
// stored as plain text ("inline string"), never as a formula, so a name starting
// with =, +, - or @ can never run. Text is UTF-8, so Indian names, Malayalam and ₹ keep.

const encoder = new TextEncoder();

// --- A zip with no compression ("stored"), which every spreadsheet app opens -----------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

export function zip(files) {
  const parts = [];
  const central = [];
  let offset = 0;
  const u16 = (value) => [value & 0xff, (value >>> 8) & 0xff];
  const u32 = (value) => [value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff];
  for (const file of files) {
    const name = encoder.encode(file.name);
    const data = typeof file.data === "string" ? encoder.encode(file.data) : file.data;
    const crc = crc32(data);
    // Version 20, UTF-8 names (bit 11), stored, no date.
    const header = [...u32(0x04034b50), ...u16(20), ...u16(0x0800), ...u16(0), ...u16(0), ...u16(0x21), ...u32(crc), ...u32(data.length), ...u32(data.length), ...u16(name.length), ...u16(0)];
    parts.push(Uint8Array.from(header), name, data);
    central.push(Uint8Array.from([...u32(0x02014b50), ...u16(20), ...u16(20), ...u16(0x0800), ...u16(0), ...u16(0), ...u16(0x21), ...u32(crc), ...u32(data.length), ...u32(data.length), ...u16(name.length), ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(offset)]), name);
    offset += header.length + name.length + data.length;
  }
  const centralSize = central.reduce((total, part) => total + part.length, 0);
  const end = Uint8Array.from([...u32(0x06054b50), ...u16(0), ...u16(0), ...u16(files.length), ...u16(files.length), ...u32(centralSize), ...u32(offset), ...u16(0)]);
  const all = [...parts, ...central, end];
  const out = new Uint8Array(all.reduce((total, part) => total + part.length, 0));
  let at = 0;
  for (const part of all) { out.set(part, at); at += part.length; }
  return out;
}

// --- The workbook --------------------------------------------------------------------------

const escapeXml = (text) => String(text)
  // Characters XML cannot hold at all are dropped.
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, "")
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const columnName = (index) => {
  let name = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  return name;
};

// Styles: 0 plain, 1 bold, 2 a number with two decimals, 3 a whole number, 4 bold number with two decimals.
const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="1"><numFmt numFmtId="164" formatCode="0.00"/></numFmts>
<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>
<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>
<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="5">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="1" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="164" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1" applyNumberFormat="1"/>
</cellXfs>
</styleSheet>`;

/**
 * A cell: a string (always text), a number, or { value, style: "decimal" | "whole", bold }.
 * Returns the cell's XML, or "" for an empty cell.
 */
function cellXml(cell, ref) {
  if (cell == null || cell === "") return "";
  const object = typeof cell === "object" ? cell : { value: cell };
  const { value } = object;
  if (value == null || value === "") return "";
  if (typeof value === "number" && Number.isFinite(value)) {
    const style = object.style === "decimal" ? (object.bold ? 4 : 2) : object.style === "whole" ? 3 : object.bold ? 1 : 0;
    return `<c r="${ref}"${style ? ` s="${style}"` : ""}><v>${value}</v></c>`;
  }
  return `<c r="${ref}" t="inlineStr"${object.bold ? ' s="1"' : ""}><is><t xml:space="preserve">${escapeXml(value)}</t></is></c>`;
}

function sheetXml(rows, widths = []) {
  const cols = widths.length ? `<cols>${widths.map((width, index) => `<col min="${index + 1}" max="${index + 1}" width="${width}" customWidth="1"/>`).join("")}</cols>` : "";
  const body = rows.map((row, r) => {
    const cells = (row || []).map((cell, c) => cellXml(cell, `${columnName(c)}${r + 1}`)).join("");
    return `<row r="${r + 1}">${cells}</row>`;
  }).join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${cols}<sheetData>${body}</sheetData></worksheet>`;
}

/** A sheet name Excel accepts: at most 31 characters, none of : \ / ? * [ ]. */
export const sheetName = (name, used = new Set()) => {
  const base = String(name || "Sheet").replace(/[:\\/?*[\]]/g, " ").trim().slice(0, 31) || "Sheet";
  let candidate = base;
  for (let n = 2; used.has(candidate.toLowerCase()); n += 1) candidate = `${base.slice(0, 28)} ${n}`;
  used.add(candidate.toLowerCase());
  return candidate;
};

/**
 * @param {{ name: string, rows: Array<Array<string|number|object>>, widths?: number[] }[]} sheets
 * @returns {Uint8Array} the .xlsx file
 */
export function buildXlsx(sheets) {
  const used = new Set();
  const named = sheets.map((sheet) => ({ ...sheet, name: sheetName(sheet.name, used) }));
  const files = [
    { name: "[Content_Types].xml", data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${named.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")}</Types>` },
    { name: "_rels/.rels", data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
    { name: "xl/workbook.xml", data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${named.map((sheet, i) => `<sheet name="${escapeXml(sheet.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>` },
    { name: "xl/_rels/workbook.xml.rels", data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${named.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}<Relationship Id="rId${named.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>` },
    { name: "xl/styles.xml", data: STYLES },
    ...named.map((sheet, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, data: sheetXml(sheet.rows, sheet.widths) })),
  ];
  return zip(files);
}

// --- A report as a workbook --------------------------------------------------------------------

const cellValue = (value) => (value && typeof value === "object" && "value" in value ? value.value : value);

/**
 * One sheet per section. Durations (minutes) become two real-number columns: hours
 * with two decimals, and minutes. Money is a plain number in the workspace currency.
 */
export function reportWorkbook(report, range, { currency = "INR" } = {}) {
  return report.sections.map((section) => {
    const header = [];
    for (const column of section.columns) {
      if (column.type === "duration") header.push({ value: `${column.label} (hours)`, bold: true }, { value: `${column.label} (minutes)`, bold: true });
      else if (column.type === "money") header.push({ value: `${column.label} (${currency})`, bold: true });
      else header.push({ value: column.label || "", bold: true });
    }
    const line = (row, bold = false) => section.columns.flatMap((column) => {
      const value = cellValue(row[column.key]);
      if (column.type === "duration") {
        if (value === "" || value == null) return ["", ""];
        return [{ value: Math.round((Number(value) / 60) * 100) / 100, style: "decimal", bold }, { value: Number(value), style: "whole", bold }];
      }
      if (column.type === "money" || column.type === "hours") return [value === "" || value == null ? "" : { value: Number(value), style: "decimal", bold }];
      if (column.type === "number") return [value === "" || value == null ? "" : { value: Number(value), style: "whole", bold }];
      return [{ value: value == null ? "" : String(value), bold }];
    });
    const rows = [
      [{ value: report.title, bold: true }],
      [`${range.label}`, range.from, range.to],
      [],
      [{ value: section.title, bold: true }],
      header,
      ...section.rows.map((row) => line(row)),
      ...(section.total && section.rows.length ? [line(section.total, true)] : []),
      ...(section.note ? [[], [section.note]] : []),
    ];
    return { name: section.title, rows, widths: header.map((cell) => Math.min(40, Math.max(10, String(cell.value).length + 2))) };
  });
}
