import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { products } from "../src/db/schema.js";
import type { RfqDetailDto } from "../src/rfqs/schemas.js";
import { getAiUsage } from "../src/usage/service.js";
import type { AiUsageDto } from "../src/usage/schemas.js";
import { createTestApp, DEMO_ORG_ID, fakeExtractor, sampleRfq } from "./helpers/app.js";
import { signToken } from "./helpers/auth.js";

let t: Awaited<ReturnType<typeof createTestApp>>;
beforeEach(async () => {
  t = await createTestApp(fakeExtractor(undefined, (b) => (b.length < 50 ? { text: "", readable: false, problem: "blank" } : { text: "rfq text", readable: true })));
});
afterEach(() => t.close());

const usage = async (): Promise<AiUsageDto> => (await t.app.inject({ method: "GET", url: "/v1/ai-usage" })).json();
const PDF = Buffer.from("%PDF-1.7\n" + "x".repeat(100));

describe("AI usage", () => {
  it("is empty for a new organization", async () => {
    const u = await usage();
    expect(u).toMatchObject({ days: 30, extraction: { runs: 0, latencyP50Ms: null }, tokens: { input: 0, estimatedCostUsd: null }, daily: [] });
    expect(u.corrections).toMatchObject({ rfqsReviewed: 0, rfqsUntouched: 0 });
  });

  it("counts runs, failures, tokens and what people corrected", async () => {
    const rfq: RfqDetailDto = (await t.app.inject({ method: "POST", url: "/v1/rfqs/extract", payload: { text: "rfq" } })).json();
    await t.app.inject({ method: "POST", url: "/v1/rfqs/extract-document", payload: { fileName: "a.pdf", data: PDF.toString("base64") } });
    await t.app.inject({ method: "POST", url: "/v1/rfqs/extract-document", payload: { fileName: "b.pdf", data: Buffer.from("%PDF-").toString("base64") } });

    // Confirm with: company changed, first item's quantity changed, last item removed, one item added.
    const items = rfq.items.slice(0, -1).map(({ description, productCode, quantity, unit, specs, targetPrice, id }, i) => ({
      id, description, productCode, quantity: i === 0 ? 2500 : quantity, unit, specs, targetPrice,
    }));
    items.push({ id: undefined as never, description: "Added by hand", productCode: null, quantity: 1, unit: "pcs", specs: [], targetPrice: null });
    const review = await t.app.inject({
      method: "PUT",
      url: `/v1/rfqs/${rfq.id}/review`,
      payload: {
        updatedAt: rfq.updatedAt, confirm: true, customer: { ...rfq.customer, company: "Northwind Fab (corrected)" },
        rfqReference: rfq.rfqReference, requestedDeliveryDate: rfq.requestedDeliveryDate, deliveryLocation: rfq.deliveryLocation,
        currency: rfq.currency, paymentTerms: rfq.paymentTerms, notes: rfq.notes, missingInfo: rfq.missingInfo,
        items: items.map(({ id, ...rest }) => (id ? { id, ...rest } : rest)),
      },
    });
    expect(review.statusCode).toBe(200);

    // A product decision without AI: counted as decided, not as accepting a suggestion.
    await t.app.inject({ method: "POST", url: "/v1/products", payload: { sku: "HB-M8", name: "Hex bolt", description: null, category: null, unit: "pcs", price: null, currency: null, leadTimeDays: null, active: true } });
    const [p] = await t.db.select().from(products).where(eq(products.sku, "HB-M8"));
    const confirmed: RfqDetailDto = review.json();
    await t.app.inject({ method: "PUT", url: `/v1/rfqs/${rfq.id}/matches/${confirmed.items[0]!.id}`, payload: { productId: p!.id } });

    const u = await usage();
    expect(u.extraction).toMatchObject({ runs: 2, failed: 0, latencyP50Ms: 1234, inputTokens: 1000, outputTokens: 600 });
    expect(u.transcription).toMatchObject({ runs: 2, failed: 1, inputTokens: 3000 });
    expect(u.daily).toEqual([{ day: new Date().toISOString().slice(0, 10), succeeded: 2, failed: 0 }]);
    expect(u.corrections).toMatchObject({
      rfqsReviewed: 1,
      rfqsUntouched: 0,
      items: { extracted: sampleRfq.lineItems.length, edited: 1, removed: 1, added: 1 },
    });
    expect(u.corrections.fieldEdits).toMatchObject({ company: 1, contact: 0, deliveryDate: 0 });
    expect(u.suggestions).toMatchObject({ decided: 1, acceptedAsSuggested: 0, changed: 0, pending: 0 });

    const priced = await getAiUsage(t.db, DEMO_ORG_ID, 30, { input: 0.1, output: 0.4 });
    // (1000 + 3000) in × $0.10/M + (600 + 800) out × $0.40/M
    expect(priced.tokens.estimatedCostUsd).toBeCloseTo((4000 * 0.1 + 1400 * 0.4) / 1e6, 6);
  });

  it("only counts the caller's organization", async () => {
    await t.app.inject({ method: "POST", url: "/v1/rfqs/extract", payload: { text: "rfq" } });
    const other = "44444444-4444-4444-8444-444444444444";
    const auth = { authorization: `Bearer ${await signToken({ sub: other })}` };
    await t.app.inject({ method: "POST", url: "/v1/organizations", payload: { name: "Other" }, headers: auth });
    const theirs: AiUsageDto = (await t.app.inject({ method: "GET", url: "/v1/ai-usage", headers: auth })).json();
    expect(theirs.extraction.runs).toBe(0);
    expect((await usage()).extraction.runs).toBe(1);
  });
});
