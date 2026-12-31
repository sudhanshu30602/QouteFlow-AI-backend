import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { locateEvidence, type Evidence, type Span } from "../src/extraction/evidence.js";
import { RFQSchema, type RFQ } from "../src/extraction/schema.js";
import { createTestApp, fakeExtractor } from "./helpers/app.js";

/** The labelled RFQs of the extraction evals. The rules were written from the first set; two later fixes came from the other two. */
const SETS = [["evals/rfqs", "evals/expected"], ["evals/holdout/rfqs", "evals/holdout/expected"], ["evals/holdout2/rfqs", "evals/holdout2/expected"]] as const;
const cases = SETS.flatMap(([texts, labels]) =>
  readdirSync(texts).filter((f) => f.endsWith(".txt")).map((f) => ({
    name: f.replace(".txt", ""),
    text: readFileSync(`${texts}/${f}`, "utf8"),
    rfq: RFQSchema.parse(JSON.parse(readFileSync(`${labels}/${f.replace(".txt", ".json")}`, "utf8"))),
  })),
);
const all = (e: Evidence) => [...Object.values(e.header), ...e.items.flatMap((i) => Object.values(i))];
const rfq = (change: Partial<RFQ>): RFQ => ({
  customer: { company: null, contactName: null, email: null, phone: null }, rfqReference: null, requestedDeliveryDate: null,
  deliveryLocation: null, currency: null, paymentTerms: null, lineItems: [], notes: null, missingInfo: [], injectionSuspected: false,
  confidence: 1, ...change,
});
const item = (description: string, quantity: number | null, unit: string | null = null, targetPrice: number | null = null) => ({
  description, quantity, unit, targetPrice, productCode: null, specs: [],
});
const shown = (text: string, span: Span | null | undefined) => (span ? text.slice(span.start, span.end) : span);

describe("source evidence", () => {
  it("finds nearly every labelled value", () => {
    const spans = cases.flatMap((c) => all(locateEvidence(c.text, c.rfq)));
    expect(spans.length).toBeGreaterThan(400);
    expect(spans.filter(Boolean).length / spans.length).toBeGreaterThan(0.95);
  });

  it("shows the quantity itself, never another number", () => {
    for (const { text, rfq, name } of cases) {
      locateEvidence(text, rfq).items.forEach((e, i) => {
        if (!e.quantity) return;
        const s = shown(text, e.quantity)!;
        const n = s === "two hundred" ? 200 : Number(s.replace(/,/g, ""));
        expect(n, `${name} item ${i + 1}`).toBe(rfq.lineItems[i]!.quantity);
      });
    }
  });

  it("finds nothing for invented values", () => {
    for (const { text, rfq: real, name } of cases) {
      const e = locateEvidence(text, {
        ...real,
        customer: { company: "Invented Holdings Ltd", contactName: "Nobody Here", email: "x@invented.example", phone: "+1 999 888 7766" },
        rfqReference: "ZZ-99999", requestedDeliveryDate: "2031-11-23", currency: "CHF", paymentTerms: "Net 97", deliveryLocation: "Reykjavik harbour",
        notes: "Paint everything purple",
        lineItems: real.lineItems.map((l) => ({ ...l, quantity: 98765, targetPrice: 4321.5, unit: "furlongs" })),
      });
      expect(Object.values(e.header).filter(Boolean), name).toEqual([]);
      for (const i of e.items) expect([i.quantity, i.targetPrice, i.unit], name).toEqual([null, null, null]);
    }
  });

  it("doesn't pass off similar text as evidence", () => {
    const text = "Payment 45 days net. Deliver by 03/04/2027 to Pune. Call 98765 43210.\n1. Bolt M8 x 40 - 12 pcs\n2. Nut M8 - 8 pcs";
    const e = locateEvidence(text, rfq({
      paymentTerms: "30 days net", requestedDeliveryDate: "2027-04-05", lineItems: [item("Bolt M8 x 40", 40, "pcs"), item("Nut M8", 2)],
    }));
    expect(e.header).toEqual({ paymentTerms: null, requestedDeliveryDate: null });
    // 40 is part of a size, and 2 is only the list number.
    expect(e.items.map((i) => i.quantity)).toEqual([null, null]);
  });

  it("tells apart equal numbers, sizes and counts", () => {
    const text = "cat6 patch panel x 3\nCopper elbow 20mm - 20 pcs @ Rs. 20 each\nflange 200 x 800 - five nos";
    const e = locateEvidence(text, rfq({ lineItems: [item("cat6 patch panel", 3), item("Copper elbow 20mm", 20, "pcs", 20), item("flange 200 x 800", 5, "pcs")] }));
    expect(e.items.map((i) => shown(text, i.quantity))).toEqual(["3", "20", "five"]);
    expect(e.items[1]!.quantity!.start).toBe(text.indexOf("20 pcs"));
    expect(e.items[1]!.targetPrice!.start).toBe(text.indexOf("20 each"));
    expect(shown(text, e.items[2]!.unit)).toBe("nos");
  });

  it("gives offsets into the original text, whatever its characters", () => {
    const text = "İSTANBUL 😀 ﬁrma\r\nमांग: Bolt — 5 pcs, 12 March 2027, ₹ only";
    const e = locateEvidence(text, rfq({ requestedDeliveryDate: "2027-03-12", currency: "INR", lineItems: [item("Bolt", 5, "pcs")] }));
    expect([shown(text, e.header.requestedDeliveryDate), shown(text, e.header.currency), shown(text, e.items[0]!.quantity)]).toEqual(["12 March 2027", "₹", "5"]);
  });

  it("stays fast on a long RFQ", () => {
    const lines = Array.from({ length: 400 }, (_, i) => item(`Hex bolt M${i} x ${i + 7}, grade 8.8, zinc plated`, i + 1, "pcs"));
    const text = lines.map((l) => `- ${l.description.replace("zinc plated", "zinc-coated and plated")} : ${l.quantity} pcs`).join("\n");
    const started = performance.now();
    const e = locateEvidence(text, rfq({ lineItems: lines }));
    expect(performance.now() - started).toBeLessThan(1500);
    expect(e.items.every((i, n) => shown(text, i.quantity) === String(n + 1))).toBe(true);
  });

  it("comes with the RFQ and keeps pointing at what the AI read after an edit", async () => {
    const text = "Please send 40 pcs ball valve to Pune";
    const t = await createTestApp(fakeExtractor(() => rfq({ customer: { company: "Ghost Ltd", contactName: null, email: null, phone: null }, lineItems: [item("ball valve", 40, "pcs")] })));
    try {
      const made = (await t.app.inject({ method: "POST", url: "/v1/rfqs/extract", payload: { text } })).json();
      expect(made.evidence.header).toEqual({ company: null });
      expect(shown(text, made.evidence.items[0].quantity)).toBe("40");
      const { updatedAt, customer, rfqReference, requestedDeliveryDate, deliveryLocation, currency, paymentTerms, notes, missingInfo, items } = made;
      const edited = await t.app.inject({
        method: "PUT", url: `/v1/rfqs/${made.id}/review`,
        payload: { updatedAt, confirm: false, customer, rfqReference, requestedDeliveryDate, deliveryLocation, currency, paymentTerms, notes, missingInfo, items: [{ ...items[0], quantity: 50 }] },
      });
      expect(edited.json().evidence).toEqual(made.evidence);
    } finally {
      await t.close();
    }
  });
});
