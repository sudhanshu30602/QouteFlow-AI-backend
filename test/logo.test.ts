import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { auditEvents, companyLogos, memberships, organizations, products } from "../src/db/schema.js";
import type { QuoteDetailDto } from "../src/quotes/schemas.js";
import { createTestApp, DEMO_ORG_ID, fakeExtractor, sampleRfq } from "./helpers/app.js";
import { signToken } from "./helpers/auth.js";

const REP = "22222222-2222-4222-8222-222222222222";
const STRANGER = "33333333-3333-4333-8333-333333333333";
const SETTINGS = {
  currency: "INR", defaultTaxRate: 18, maxDiscountPercent: 50, quoteValidityDays: 30, approvalThreshold: null,
  legalName: "Acme Pvt Ltd", address: null, email: null, phone: null, taxId: null,
};
const picture = (width: number, height: number, background: string | { r: number; g: number; b: number; alpha: number } = "#0f4c81") =>
  sharp({ create: { width, height, channels: 4, background } });
/** Width and height of the pictures inside a PDF. */
const images = (pdf: Buffer) => {
  const objects = pdf.toString("latin1").split("endobj").filter((o) => o.includes("/Subtype /Image"));
  return objects.map((o) => [/\/Width (\d+)/.exec(o)?.[1], /\/Height (\d+)/.exec(o)?.[1]].map(Number));
};

describe("company logo", () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  const req = (method: "GET" | "POST" | "PUT", url: string, payload?: object, headers = {}) => t.app.inject({ method, url, payload, headers });
  const put = (data: Buffer | null, headers = {}) => req("PUT", "/v1/settings/logo", { data: data && data.toString("base64") }, headers);
  const as = async (sub: string) => ({ authorization: `Bearer ${await signToken({ sub })}` });

  beforeEach(async () => {
    const item = { description: "bolt", productCode: null, quantity: 10, unit: "pcs", specs: [], targetPrice: null };
    t = await createTestApp(fakeExtractor(() => ({ ...sampleRfq, missingInfo: [], lineItems: [item] })));
    await t.db.insert(memberships).values({ userId: REP, organizationId: DEMO_ORG_ID, role: "sales_rep" });
    await req("PUT", "/v1/settings", SETTINGS);
  });
  afterEach(() => t.close());

  it("redraws PNG, JPEG and WebP as a small PNG on white", async () => {
    expect((await req("GET", "/v1/settings/logo")).statusCode).toBe(404);
    for (const bytes of [
      await picture(3000, 1000, { r: 0, g: 0, b: 0, alpha: 0 }).png().toBuffer(),
      await picture(3000, 1000, "white").jpeg().toBuffer(),
      await picture(3000, 1000, "white").webp().toBuffer(),
    ]) {
      const saved = await put(bytes);
      expect(saved.statusCode, saved.body).toBe(200);
      const res = await req("GET", "/v1/settings/logo", undefined, await as(REP));
      expect(res.headers["content-type"]).toBe("image/png");
      expect(await sharp(res.rawPayload).metadata()).toMatchObject({ format: "png", width: 900, height: 300, hasAlpha: false });
      // Transparent became white, not black.
      expect((await sharp(res.rawPayload).stats()).channels[0]!.min).toBeGreaterThan(250);
    }
  });

  it("refuses anything that isn't a readable picture, and keeps the old logo", async () => {
    await put(await picture(100, 50).png().toBuffer());
    const { logoId } = (await req("GET", "/v1/settings")).json();
    const png = await picture(600, 600).png().toBuffer();
    const bad: [string, Buffer][] = [
      ["svg", Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>')],
      ["pdf", Buffer.from("%PDF-1.7 x")],
      ["cut off", png.subarray(0, 60)],
      ["broken inside", Buffer.concat([png.subarray(0, 45), Buffer.alloc(200, 7), png.subarray(245)])],
      ["empty", Buffer.alloc(0)],
      ["too many pixels", await picture(8000, 6000).png().toBuffer()],
      ["over 2 MB", Buffer.concat([png, Buffer.alloc(2 * 1024 * 1024)])],
    ];
    for (const [name, bytes] of bad) expect((await put(bytes)).statusCode, name).toBe(400);
    expect((await req("GET", "/v1/settings")).json().logoId).toBe(logoId);
  });

  it("is only for owners and admins to change, and stays inside the workspace", async () => {
    const logo = await picture(100, 50).png().toBuffer();
    expect((await put(logo, await as(REP))).statusCode).toBe(403);
    await put(logo);
    await put(logo);
    expect(await t.db.select().from(companyLogos)).toHaveLength(1);
    const events = (await t.db.select().from(auditEvents)).filter((e) => JSON.stringify(e.changes).includes("logo"));
    expect(events.map((e) => e.changes)).toEqual([[{ field: "logo" }]]);

    const [other] = await t.db.insert(organizations).values({ name: "Other" }).returning();
    await t.db.insert(memberships).values({ userId: STRANGER, organizationId: other!.id, role: "owner" });
    expect((await req("GET", "/v1/settings/logo", undefined, await as(STRANGER))).statusCode).toBe(404);
    // Saving the settings form doesn't touch it.
    await req("PUT", "/v1/settings", SETTINGS);
    expect((await req("GET", "/v1/settings")).json().logoId).not.toBeNull();
  });

  it("prints the current logo on drafts and freezes it when the quote is issued", async () => {
    const rfq = (await req("POST", "/v1/rfqs/extract", { text: "rfq" })).json();
    const { updatedAt, customer, rfqReference, requestedDeliveryDate, deliveryLocation, currency, paymentTerms, notes, missingInfo, items } = rfq;
    await req("PUT", `/v1/rfqs/${rfq.id}/review`, {
      updatedAt, confirm: true, customer, rfqReference, requestedDeliveryDate, deliveryLocation, currency, paymentTerms, notes, missingInfo, items,
    });
    await req("POST", "/v1/products/import", { csv: "sku,name,unit,price,currency\nB-1,Bolt,pcs,100,INR" });
    const [product] = await t.db.select().from(products);
    await req("PUT", `/v1/rfqs/${rfq.id}/matches/${rfq.items[0].id}`, { productId: product!.id });
    const quote: QuoteDetailDto = (await req("POST", `/v1/rfqs/${rfq.id}/quotes`)).json();
    const pdf = async (version: number) => images((await req("GET", `/v1/quotes/${quote.id}/versions/${version}/pdf`)).rawPayload);

    expect(await pdf(1)).toEqual([]);
    await put(await picture(300, 100).png().toBuffer());
    expect(await pdf(1)).toEqual([[300, 100]]);
    const issued = await req("POST", `/v1/quotes/${quote.id}/issue`, { updatedAt: quote.current.updatedAt });
    expect(issued.statusCode, issued.body).toBe(200);

    await put(await picture(200, 200).png().toBuffer());
    await req("POST", `/v1/quotes/${quote.id}/versions`);
    expect(await pdf(1)).toEqual([[300, 100]]);
    expect(await pdf(2)).toEqual([[200, 200]]);
    await put(null);
    expect(await pdf(1)).toEqual([[300, 100]]);
    expect(await pdf(2)).toEqual([]);
  });
});
