import { deflateRawSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { extractionRuns, rfqDocuments, rfqs } from "../src/db/schema.js";
import { callTimeoutFor, DEFAULT_TOTAL_TIMEOUT_MS } from "../src/extraction/extract.js";
import { HIDDEN_NOTE, sniffSpreadsheet, spreadsheetToText, XLS_MIME, XLSX_MIME } from "../src/extraction/spreadsheet.js";
import { createTestApp, fakeExtractor, sampleRfq } from "./helpers/app.js";

type Cells = (string | number | null | XLSX.CellObject)[][];
const book = (sheets: Record<string, Cells>, change?: (wb: XLSX.WorkBook) => void, bookType: "xlsx" | "xls" = "xlsx") => {
  const wb = XLSX.utils.book_new();
  for (const [name, rows] of Object.entries(sheets)) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), name);
  change?.(wb);
  return XLSX.write(wb, { type: "buffer", bookType, compression: true }) as Buffer;
};
const read = (b: Buffer) => spreadsheetToText(b, sniffSpreadsheet(b)!);

/** A zip with one workbook entry and one other entry. */
function zip(name: string, data: Buffer, claimedSize = data.length) {
  const parts: Buffer[] = [], directory: Buffer[] = [];
  let offset = 0;
  for (const [n, d, size] of [["xl/workbook.xml", Buffer.from("<x/>"), 4], [name, data, claimedSize]] as const) {
    const packed = deflateRawSync(d);
    const local = Buffer.alloc(30), central = Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50); local.writeUInt16LE(8, 8); local.writeUInt32LE(packed.length, 18); local.writeUInt32LE(size, 22); local.writeUInt16LE(n.length, 26);
    central.writeUInt32LE(0x02014b50); central.writeUInt16LE(8, 10); central.writeUInt32LE(packed.length, 20); central.writeUInt32LE(size, 24);
    central.writeUInt16LE(n.length, 28); central.writeUInt32LE(offset, 42);
    parts.push(local, Buffer.from(n), packed); directory.push(central, Buffer.from(n));
    offset += 30 + n.length + packed.length;
  }
  const dir = Buffer.concat(directory), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(2, 8); end.writeUInt16LE(2, 10); end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, dir, end]);
}

describe("reading Excel files", () => {
  const rows: Cells = [
    ["Request for quotation"],
    ["Buyer:", "Acme Ltd"],
    [],
    ["Sr", "Item", "Code", "Qty", "Unit"],
    [1, "Hex bolt\nM8 x 40", null, { t: "n", v: 1200, z: "#,##0" }, "pcs"],
    [2, "Scanner", 8901234567890, 2.5, "kg"],
  ];
  const text = [
    "Request for quotation", "Buyer: | Acme Ltd", "", "Sr | Item | Code | Qty | Unit",
    "1 | Hex bolt M8 x 40 |  | 1,200 | pcs", "2 | Scanner | 8901234567890 | 2.5 | kg",
  ].join("\n");

  it("writes rows as lines and keeps values under their headings, in both formats", () => {
    const [xlsx, xls] = [book({ RFQ: rows }), book({ RFQ: rows }, undefined, "xls")];
    expect([sniffSpreadsheet(xlsx), sniffSpreadsheet(xls)]).toEqual([XLSX_MIME, XLS_MIME]);
    expect(read(xlsx)).toBe(text);
    expect(read(xls)).toBe(text);
  });

  it("writes dates in full, whatever their format and date system", () => {
    const date = (z: string, v = 46450): XLSX.CellObject => ({ t: "n", v, z });
    const cells: Cells = [[date("m/d/yy"), date("dd/mm/yyyy"), date("d-mmm"), date("h:mm", 0.5), { t: "n", v: 46450 }]];
    expect(read(book({ A: cells }))).toBe("4 March 2027 | 4 March 2027 | 4 March 2027 | 12:00 | 46450");
    const old = book({ A: [[date("m/d/yy", 46450 - 1462)]] }, (wb) => { wb.Workbook = { WBProps: { date1904: true } }; });
    expect(read(old)).toBe("4 March 2027");
  });

  it("names the sheets when there are several, and says when something is hidden", () => {
    expect(read(book({ A: [["x"]], Empty: [[]], B: [["y"]] }))).toBe("Sheet: A\nx\n\nSheet: B\ny");
    const b = book({ A: [["Item", "Our cost"], ["Bolt", 5], ["Old nut", 6]], Secret: [["internal"]] }, (wb) => {
      wb.Sheets.A!["!cols"] = [{}, { hidden: true }];
      wb.Sheets.A!["!rows"] = [{}, {}, { hidden: true }];
      wb.Workbook = { Sheets: [{ Hidden: 0 }, { Hidden: 1 }] };
    });
    expect(read(b)).toBe(`Item\nBolt\n\n${HIDDEN_NOTE}`);
  });

  it("isn't slowed down by a last cell far below the others", () => {
    const b = book({ A: [["Bolt", 5]] }, (wb) => { wb.Sheets.A!["!ref"] = "A1:C900000"; wb.Sheets.A!.C900000 = { t: "s", v: "end" }; });
    const started = performance.now();
    expect(read(b)).toBe("Bolt | 5\n\nend");
    expect(performance.now() - started).toBeLessThan(1000);
  }, 60_000);

  it("refuses files that unpack to too much, even if they claim to be small", () => {
    const bomb = zip("xl/worksheets/sheet1.xml", Buffer.alloc(60 * 1024 * 1024, 32), 100);
    expect(bomb.length).toBeLessThan(100_000);
    expect(() => read(bomb)).toThrow("too large when unpacked");
  });

  it("refuses damaged, empty and other files with a clear message", () => {
    expect(() => read(book({ A: [[]] }))).toThrow("no visible text");
    const good = book({ A: rows });
    const broken = Buffer.from(good);
    broken.fill(7, 60, 300);
    expect(() => read(broken)).toThrow("can't be read");
    expect(() => read(Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(3000)]))).toThrow("can't be read");
    const locked = XLSX.CFB.utils.cfb_new();
    for (const part of ["/EncryptionInfo", "/EncryptedPackage"]) XLSX.CFB.utils.cfb_add(locked, part, Buffer.alloc(40));
    expect(() => read(XLSX.CFB.write(locked, { type: "buffer" }) as Buffer)).toThrow("protected with a password");
    expect(sniffSpreadsheet(Buffer.from("PK\u0003\u0004 not really"))).toBeNull();
    expect(sniffSpreadsheet(Buffer.from("sku,name"))).toBeNull();
  });
});

describe("Excel RFQ upload", () => {
  let t: Awaited<ReturnType<typeof createTestApp>> | undefined;
  afterEach(async () => {
    await t?.close();
    t = undefined;
  });
  const upload = (data: Buffer, fileName = "rfq.xlsx") =>
    t!.app.inject({ method: "POST", url: "/v1/rfqs/extract-document", payload: { fileName, data: data.toString("base64") } });

  it("extracts from the cells without an AI reading step, and keeps the file", async () => {
    const extractor = fakeExtractor(() => ({ ...sampleRfq, lineItems: [{ ...sampleRfq.lineItems[0]!, description: "Ball valve", quantity: 40, unit: "pcs" }] }));
    t = await createTestApp(extractor);
    const file = book({ A: [["Item", "Qty", "Unit"], ["Ball valve", 40, "pcs"]] });
    const res = await upload(file);
    expect(res.statusCode, res.body).toBe(201);
    const rfq = res.json();
    expect(rfq).toMatchObject({
      status: "extracted", sourceText: "Item | Qty | Unit\nBall valve | 40 | pcs",
      source: { kind: "document", document: { fileName: "rfq.xlsx", mimeType: XLSX_MIME } },
    });
    const { start, end } = rfq.evidence.items[0].quantity;
    expect(rfq.sourceText.slice(start, end)).toBe("40");
    expect(extractor.reads).toBe(0);
    expect((await t.db.select().from(extractionRuns)).map((r) => r.kind)).toEqual(["extract"]);
    const back = await t.app.inject({ method: "GET", url: `/v1/rfqs/${rfq.id}/document` });
    expect(back.rawPayload.equals(file)).toBe(true);
  });

  it("explains what to do when a very long list fails", async () => {
    t = await createTestApp(fakeExtractor(() => new Error("no response within 55000 ms")));
    const list = (n: number) => book({ A: Array.from({ length: n }, (_, i) => [i + 1, `Hex bolt M8 x ${i}, zinc plated, grade 8.8`, 10, "pcs"]) });
    expect((await upload(list(400))).json().error.message).toContain("Split it into parts of up to 300 items");
    expect((await upload(list(20))).json().error.message).toBe("AI extraction failed; the RFQ was saved for retry");
  });

  it("gives long texts more time, within the total limit", () => {
    expect([500, 4000, 9000, 50_000].map((n) => callTimeoutFor("x".repeat(n)))).toEqual([20_000, 20_000, 40_000, 55_000]);
    expect(callTimeoutFor("x".repeat(50_000))).toBeLessThan(DEFAULT_TOTAL_TIMEOUT_MS);
  });

  it("stores nothing when the file can't be used", async () => {
    t = await createTestApp();
    const long = book({ A: Array.from({ length: 3000 }, (_, i) => [i, `A rather long description of item number ${i}`]) });
    const res = await upload(long);
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toMatchObject({ code: "DOCUMENT_REJECTED", message: expect.stringContaining("too much text") });
    expect(await t.db.select().from(rfqs)).toHaveLength(0);
    expect(await t.db.select().from(rfqDocuments)).toHaveLength(0);
  });
});
