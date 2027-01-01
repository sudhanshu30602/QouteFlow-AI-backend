import PDFDocument from "pdfkit";
import type { PartySnapshot } from "../db/schema.js";
import type { QuoteDetailDto } from "./schemas.js";

/**
 * Quote document (F15), drawn from a stored version only, so the same version always gives the
 * same document. Drafts carry a "DRAFT" mark and the seller's current settings; issued versions
 * use the seller details and logo frozen at issue. No signatures, stamps or approval marks are added.
 *
 * Amounts are written with the currency code (INR 1,250.00) because the built-in PDF fonts
 * have no ₹ glyph.
 */

const MARGIN = 48;
/** Largest size of the logo, in points. */
const LOGO = { width: 170, height: 54 };
const GREY = "#666666";
const LINE = "#d0d0d0";

export function renderQuotePdf(quote: QuoteDetailDto, draftSeller: PartySnapshot, logo: Buffer | null = null): Promise<Buffer> {
  const v = quote.current;
  const isDraft = v.status === "draft";
  const seller = v.seller ?? draftSeller;
  const digits = v.pricingRules.minorDigits;
  const money = (n: number | null) =>
    n === null ? "not priced" : `${v.currency} ${n.toLocaleString("en", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
  const num = (n: number) => n.toLocaleString("en", { maximumFractionDigits: 3 });
  const date = (iso: string) =>
    new Date(iso.length === 10 ? `${iso}T00:00:00Z` : iso).toLocaleDateString("en-GB", {
      day: "numeric", month: "short", year: "numeric", timeZone: "UTC",
    });

  const doc = new PDFDocument({
    size: "A4",
    margin: MARGIN,
    bufferPages: true,
    info: { Title: `Quotation ${quote.number} v${v.version}`, Producer: "QuoteFlow AI", Creator: "QuoteFlow AI" },
  });
  const chunks: Buffer[] = [];
  doc.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });

  const width = doc.page.width - 2 * MARGIN;
  const right = doc.page.width - MARGIN;

  // ---- Header
  let top = MARGIN;
  if (logo) {
    // A PNG written by logo.ts: its size is at a fixed place in the file.
    const [w, h] = [logo.readUInt32BE(16), logo.readUInt32BE(20)];
    // Small pictures aren't stretched past their natural size (96 dpi).
    const scale = Math.min(LOGO.width / w, LOGO.height / h, 0.75);
    doc.image(logo, MARGIN, MARGIN, { width: w * scale, height: h * scale });
    top += h * scale + 10;
  }
  doc.font("Helvetica-Bold").fontSize(16).fillColor("black").text(seller.name ?? "Company name missing", MARGIN, top);
  doc.font("Helvetica").fontSize(9).fillColor(GREY);
  for (const line of partyLines(seller)) doc.text(line);
  const headerBottom = doc.y;

  doc.font("Helvetica-Bold").fontSize(20).fillColor("black").text("QUOTATION", MARGIN, MARGIN, { width, align: "right" });
  doc.font("Helvetica").fontSize(9).fillColor("black");
  const meta = [
    `No. ${quote.number}  ·  Version ${v.version}`,
    `Date: ${date(v.issuedAt ?? new Date().toISOString())}`,
    v.validUntil ? `Valid until: ${date(v.validUntil)}` : "Validity not set",
  ];
  for (const m of meta) doc.text(m, { width, align: "right" });
  doc.y = Math.max(headerBottom, doc.y) + 18;

  if (isDraft) {
    doc
      .font("Helvetica-Bold").fontSize(10).fillColor("#a15c00")
      .text("DRAFT: not a valid quotation until issued", MARGIN, doc.y, { width });
    doc.moveDown(0.8);
  }

  // ---- Customer
  doc.font("Helvetica-Bold").fontSize(9).fillColor(GREY).text("QUOTATION FOR", MARGIN, doc.y);
  doc.font("Helvetica-Bold").fontSize(11).fillColor("black").text(v.customer.name ?? "Customer company missing");
  doc.font("Helvetica").fontSize(9);
  if (v.customer.billingAddress) doc.text(v.customer.billingAddress);
  if (v.customer.contactName) doc.text(`Attn: ${v.customer.contactName}`);
  if (v.customer.address) doc.text(`Deliver to: ${v.customer.address}`);
  for (const c of [v.customer.email, v.customer.phone]) if (c) doc.text(c);
  if (v.customer.taxId) doc.text(`Tax ID: ${v.customer.taxId}`);
  doc.moveDown(1.2);

  // ---- Lines table
  const cols = [
    { key: "#", w: 22, align: "left" as const },
    { key: "Item", w: width - 22 - 70 - 80 - 42 - 42 - 85, align: "left" as const },
    { key: "Qty", w: 70, align: "right" as const },
    { key: "Unit price", w: 80, align: "right" as const },
    { key: "Disc.", w: 42, align: "right" as const },
    { key: "Tax", w: 42, align: "right" as const },
    { key: "Amount", w: 85, align: "right" as const },
  ];
  const row = (cells: string[], bold = false) => {
    doc.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(8.5).fillColor("black");
    const heights = cells.map((c, i) => doc.heightOfString(c, { width: cols[i]!.w - 6 }));
    const h = Math.max(...heights) + 8;
    if (doc.y + h > doc.page.height - MARGIN - 40) {
      doc.addPage();
      doc.y = MARGIN;
    }
    const top = doc.y;
    let x = MARGIN;
    cells.forEach((c, i) => {
      doc.text(c, x + 3, top + 4, { width: cols[i]!.w - 6, align: cols[i]!.align });
      x += cols[i]!.w;
    });
    doc.moveTo(MARGIN, top + h).lineTo(right, top + h).strokeColor(LINE).lineWidth(0.5).stroke();
    doc.y = top + h;
  };
  row(cols.map((c) => c.key), true);
  v.lines.forEach((l, i) =>
    row([
      String(i + 1),
      l.sku ? `${l.description}\n${l.sku}` : l.description,
      `${num(l.quantity)} ${l.unit}`,
      l.unitPrice === null
        ? "-"
        : l.unitPrice.toLocaleString("en", { minimumFractionDigits: digits, maximumFractionDigits: Math.max(digits, 4) }),
      l.discountPercent ? `${l.discountPercent}%` : "-",
      `${l.taxRate}%`,
      l.net === null ? "not priced" : money(l.net).replace(`${v.currency} `, ""),
    ]),
  );
  for (const c of v.charges) {
    row(["", c.label, "", "", "", `${c.taxRate}%`, money(c.amount).replace(`${v.currency} `, "")]);
  }

  // ---- Totals
  doc.moveDown(0.8);
  const totals: [string, string, boolean][] = [
    ["Subtotal", money(v.totals.subtotal), false],
    ...(v.totals.discountTotal ? ([["Includes discounts of", money(v.totals.discountTotal), false]] as [string, string, boolean][]) : []),
    ...(v.charges.length ? ([["Charges", money(v.totals.chargesTotal), false]] as [string, string, boolean][]) : []),
    ["Tax", money(v.totals.taxTotal), false],
    ["Total", money(v.totals.grandTotal), true],
  ];
  for (const [label, value, bold] of totals) {
    if (doc.y > doc.page.height - MARGIN - 60) doc.addPage();
    const y = doc.y;
    doc.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(bold ? 11 : 9).fillColor("black");
    doc.text(label, right - 260, y, { width: 140, align: "right" });
    doc.text(value, right - 115, y, { width: 115, align: "right" });
    doc.y = Math.max(doc.y, y) + 3;
  }
  if (v.totals.unpricedLines) {
    doc.font("Helvetica-Oblique").fontSize(8.5).fillColor("#a15c00")
      .text(`${v.totals.unpricedLines} line(s) are not priced and are left out of the total.`, MARGIN, doc.y + 4, { width, align: "right" });
  }

  // ---- Terms
  const terms: [string, string | null][] = [
    ["Delivery", v.deliveryEstimate],
    ["Payment terms", v.paymentTerms],
    ["Notes", v.notes],
    ["Exclusions", v.exclusions],
  ];
  doc.moveDown(1.5);
  for (const [label, value] of terms) {
    if (!value) continue;
    if (doc.y > doc.page.height - MARGIN - 60) doc.addPage();
    doc.font("Helvetica-Bold").fontSize(9).fillColor("black").text(label, MARGIN, doc.y, { width });
    doc.font("Helvetica").fontSize(9).text(value, { width });
    doc.moveDown(0.6);
  }

  // ---- Footer on every page
  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i++) {
    doc.switchToPage(range.start + i);
    doc.page.margins.bottom = 0; // writing inside the bottom margin would otherwise start a new page
    const footer = `${quote.number} · version ${v.version}${isDraft ? " · DRAFT" : ""} · page ${i + 1} of ${range.count}`;
    doc.font("Helvetica").fontSize(7.5).fillColor(GREY)
      .text(footer, MARGIN, doc.page.height - MARGIN + 10, { width, align: "center", lineBreak: false });
  }
  doc.end();
  return done;
}

function partyLines(p: PartySnapshot): string[] {
  return [p.address, [p.email, p.phone].filter(Boolean).join("  ·  "), p.taxId ? `Tax ID: ${p.taxId}` : null].filter(
    (l): l is string => !!l,
  );
}
