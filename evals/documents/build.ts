/**
 * Renders labelled text cases as documents, so reading from a file can be scored against the
 * same labels as pasted text. Run: npx tsx evals/documents/build.ts && python3 evals/documents/scan.py
 *
 * pdf   = clean digital PDF, as exported from email or Word
 * scan  = the PDF printed and scanned: grey, tilted, noisy, JPEG-compressed (made by scan.py)
 * photo = low-resolution phone photo of the page (made by scan.py)
 */
import { createWriteStream, readFileSync, writeFileSync } from "node:fs";
import PDFDocument from "pdfkit";

export const MANIFEST: { id: string; source: string; kind: "pdf" | "scan" | "photo" }[] = [
  { id: "01-clean-email", source: "evals", kind: "pdf" },
  { id: "03-table-pdf", source: "evals", kind: "pdf" },
  { id: "06-prompt-injection", source: "evals", kind: "pdf" },
  { id: "08-revised-thread", source: "evals", kind: "pdf" },
  { id: "k1-dubai-no-currency", source: "evals/holdout2", kind: "pdf" },
  { id: "k5-us-advise-qty", source: "evals/holdout2", kind: "pdf" },
  { id: "02-messy-informal", source: "evals", kind: "scan" },
  { id: "04-long-list", source: "evals", kind: "scan" },
  { id: "07-international-ambiguous-date", source: "evals", kind: "scan" },
  { id: "k3-india-rs-qty-tbd", source: "evals/holdout2", kind: "scan" },
  { id: "k6-eur-tender", source: "evals/holdout2", kind: "scan" },
  { id: "05-ambiguous", source: "evals", kind: "photo" },
];

const OUT = "evals/documents/files";

async function renderPdf(text: string, path: string) {
  const doc = new PDFDocument({ size: "A4", margin: 64, info: { Title: "RFQ", Producer: "eval", CreationDate: new Date(0) } });
  const done = new Promise<void>((r) => doc.pipe(createWriteStream(path)).on("finish", () => r()));
  doc.font("Helvetica").fontSize(10.5).text(text, { lineGap: 2 });
  doc.end();
  await done;
}

if (process.argv[1]?.endsWith("build.ts")) {
  for (const c of MANIFEST) {
    const text = readFileSync(`${c.source}/rfqs/${c.id}.txt`, "utf8");
    await renderPdf(text, `${OUT}/${c.id}.pdf`);
  }
  writeFileSync(`${OUT}/manifest.json`, JSON.stringify(MANIFEST, null, 2) + "\n");
  console.log(`Rendered ${MANIFEST.length} PDFs; run scan.py next for the scan/photo cases.`);
}
