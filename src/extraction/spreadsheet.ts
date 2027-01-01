import { inflateRawSync } from "node:zlib";
import * as XLSX from "xlsx";

/**
 * Excel RFQs → plain text, by code instead of AI: a sheet already holds exact text, so nothing can be
 * misread. The text then goes through the normal extraction, and the review screen shows it.
 *
 * It contains what a person sees when they open the file. Dates are written out ("4 March 2027"), because
 * Excel shows 3/4/27 or 4/3/27 depending on the computer. Hidden sheets, rows and columns are left out, and
 * the text says so.
 */

export const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
export const XLS_MIME = "application/vnd.ms-excel";
export type SpreadsheetMime = typeof XLSX_MIME | typeof XLS_MIME;

export const HIDDEN_NOTE = "[Hidden sheets, rows or columns in the file are not included here]";

/** A zip can unpack to a thousand times its size. */
const MAX_UNPACKED_BYTES = 20 * 1024 * 1024;
/** Cells read per file; RFQs have a few thousand at most. */
const MAX_CELLS = 100_000;

/** The message is safe to show to the user. */
export class SpreadsheetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SpreadsheetError";
  }
}

const DAMAGED = "This Excel file can't be read. Open it, save it again as .xlsx and retry";

/** Names and sizes of a zip's files, from its directory at the end. null = not a zip this can read. */
function zipEntries(zip: Buffer) {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
  if (end < 0 || end + 22 > zip.length) return null;
  const entries: { name: string; method: number; packed: number; offset: number }[] = [];
  let at = zip.readUInt32LE(end + 16);
  for (let n = zip.readUInt16LE(end + 10); n > 0; n--) {
    if (at + 46 > zip.length || zip.readUInt32LE(at) !== 0x02014b50) return null;
    const [nameLength, extra, comment] = [zip.readUInt16LE(at + 28), zip.readUInt16LE(at + 30), zip.readUInt16LE(at + 32)];
    entries.push({
      name: zip.toString("utf8", at + 46, at + 46 + nameLength),
      method: zip.readUInt16LE(at + 10),
      packed: zip.readUInt32LE(at + 20),
      offset: zip.readUInt32LE(at + 42),
    });
    at += 46 + nameLength + extra + comment;
  }
  return entries;
}

/** From the content, not the file name. null = not an Excel file. */
export function sniffSpreadsheet(bytes: Uint8Array): SpreadsheetMime | null {
  const file = Buffer.from(bytes);
  if (file.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 3, 4]))) {
    return zipEntries(file)?.some((e) => e.name === "xl/workbook.xml") ? XLSX_MIME : null;
  }
  // The container of old Office files; Word uses it too, and so do password-protected .xlsx files.
  return file.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) ? XLS_MIME : null;
}

/** Unpacks everything once under a limit. The sizes written in the file itself can't be trusted. */
function checkUnpackedSize(zip: Buffer) {
  let left = MAX_UNPACKED_BYTES;
  for (const e of zipEntries(zip) ?? []) {
    if (e.offset + 30 > zip.length) throw new SpreadsheetError(DAMAGED);
    const start = e.offset + 30 + zip.readUInt16LE(e.offset + 26) + zip.readUInt16LE(e.offset + 28);
    const packed = zip.subarray(start, start + e.packed);
    try {
      left -= e.method === 8 && packed.length ? inflateRawSync(packed, { maxOutputLength: Math.max(left, 1) }).length : packed.length;
    } catch (err) {
      const tooBig = (err as NodeJS.ErrnoException).code === "ERR_BUFFER_TOO_LARGE";
      throw new SpreadsheetError(tooBig ? "This Excel file is too large when unpacked" : DAMAGED);
    }
    if (left <= 0) throw new SpreadsheetError("This Excel file is too large when unpacked");
  }
}

const MONTHS = "January February March April May June July August September October November December".split(" ");

function cellText(cell: XLSX.CellObject, date1904: boolean): string {
  if (cell.v === undefined || cell.v === null) return "";
  let text = cell.w ?? String(cell.v);
  if (typeof cell.v === "number") {
    if (typeof cell.z === "string" && XLSX.SSF.is_date(cell.z)) {
      const d = XLSX.SSF.parse_date_code(cell.v, { date1904 });
      // Below 1 it is only a time of day.
      if (d && cell.v >= 1) text = `${d.d} ${MONTHS[d.m - 1]} ${d.y}`;
    } else if (/\dE[+-]?\d/i.test(text) || /^#+$/.test(text)) {
      // A long number, such as a barcode, that Excel shortens for display.
      text = String(cell.v);
    }
  }
  return text.replace(/\s+/g, " ").trim();
}

function sheetText(sheet: XLSX.WorkSheet, date1904: boolean, budget: { cells: number }): { text: string; hidden: boolean } {
  const rowInfo = sheet["!rows"] ?? [];
  const colInfo = sheet["!cols"] ?? [];
  const rows = new Map<number, Map<number, string>>();
  const usedCols = new Set<number>();
  let hidden = false;
  // Goes over the cells that exist, not the sheet's range: that can claim a million empty rows.
  for (const key of Object.keys(sheet)) {
    if (key.startsWith("!")) continue;
    if (--budget.cells < 0) throw new SpreadsheetError("This Excel file has too many cells. Keep only the items to quote and retry");
    const { r, c } = XLSX.utils.decode_cell(key);
    const text = cellText(sheet[key] as XLSX.CellObject, date1904);
    if (!text) continue;
    if (rowInfo[r]?.hidden || colInfo[c]?.hidden) {
      hidden = true;
      continue;
    }
    if (!rows.has(r)) rows.set(r, new Map());
    rows.get(r)!.set(c, text);
    usedCols.add(c);
  }
  const cols = [...usedCols].sort((a, b) => a - b);
  const lines: string[] = [];
  let previous: number | null = null;
  for (const r of [...rows.keys()].sort((a, b) => a - b)) {
    const cells = rows.get(r)!;
    if (previous !== null && r > previous + 1) lines.push("");
    previous = r;
    if (cells.size === 1) {
      lines.push([...cells.values()][0]!);
      continue;
    }
    // Empty cells stay, so every value keeps its place under its heading.
    const last = Math.max(...cells.keys());
    lines.push(cols.filter((c) => c <= last).map((c) => cells.get(c) ?? "").join(" | ").trimEnd());
  }
  return { text: lines.join("\n"), hidden };
}

export function spreadsheetToText(bytes: Uint8Array, mimeType: SpreadsheetMime): string {
  const file = Buffer.from(bytes);
  if (mimeType === XLSX_MIME) checkUnpackedSize(file);
  let book: XLSX.WorkBook;
  try {
    book = XLSX.read(file, { type: "buffer", cellNF: true, cellStyles: true, cellHTML: false, cellFormula: false });
  } catch (err) {
    if (err instanceof Error && /password|ECMA-376/i.test(err.message)) {
      throw new SpreadsheetError("This Excel file is protected with a password. Remove the password and retry");
    }
    throw new SpreadsheetError(DAMAGED);
  }

  const date1904 = book.Workbook?.WBProps?.date1904 ?? false;
  const budget = { cells: MAX_CELLS };
  let hidden = false;
  const sheets: { name: string; text: string }[] = [];
  book.SheetNames.forEach((name, i) => {
    const sheet = book.Sheets[name];
    if (!sheet) return;
    const { text, hidden: partly } = sheetText(sheet, date1904, budget);
    if (book.Workbook?.Sheets?.[i]?.Hidden) {
      hidden ||= !!text || partly;
      return;
    }
    hidden ||= partly;
    if (text) sheets.push({ name, text });
  });
  if (!sheets.length) throw new SpreadsheetError("This Excel file has no visible text in its cells");

  const text = sheets.length === 1 ? sheets[0]!.text : sheets.map((s) => `Sheet: ${s.name}\n${s.text}`).join("\n\n");
  return hidden ? `${text}\n\n${HIDDEN_NOTE}` : text;
}
