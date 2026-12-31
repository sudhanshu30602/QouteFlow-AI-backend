import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { can, ROLES } from "../src/auth/permissions.js";
import { memberships, products } from "../src/db/schema.js";
import { belowMinMargin, priceMargins } from "../src/quotes/pricing.js";
import type { QuoteCostsDto, QuoteDetailDto } from "../src/quotes/schemas.js";
import type { RfqDetailDto } from "../src/rfqs/schemas.js";
import { createTestApp, DEMO_ORG_ID, fakeExtractor, sampleRfq } from "./helpers/app.js";
import { signToken } from "./helpers/auth.js";

const line = (quantity: number, unitCost: number | null, net: number | null) => ({ quantity, unitCost, net });

describe("margin calculation", () => {
  it("is net minus cost, with unknown costs counted instead of treated as free", () => {
    const r = priceMargins(2, [line(10, 70, 950), line(3, 33.3333, 90), line(1, null, 500), line(1, 5, null), line(2, 5, 0)]);
    expect(r.lines).toEqual([
      { unitCost: 70, cost: 700, margin: 250, marginPercent: 26.32 },
      { unitCost: 33.3333, cost: 100, margin: -10, marginPercent: -11.11 },
      null,
      null,
      { unitCost: 5, cost: 10, margin: -10, marginPercent: null },
    ]);
    expect(r.totals).toEqual({ net: 1040, cost: 810, margin: 230, marginPercent: 22.12, linesWithoutMargin: 2 });
  });

  it("compares with the minimum exactly", () => {
    expect(belowMinMargin(2, line(1, 85, 100), 15)).toBe(false);
    expect(belowMinMargin(2, line(1, 85004, 100000), 15)).toBe(true); // 14.996%, shown as 15.00
    expect(belowMinMargin(2, line(1, 5, 0), 0)).toBe(true); // given away
    expect(belowMinMargin(2, line(1, null, 100), 15)).toBeNull();
  });
});

describe("costs in the API", () => {
  const REP = "22222222-2222-4222-8222-222222222222";
  const SETTINGS = {
    currency: "INR", defaultTaxRate: 18, maxDiscountPercent: 50, minMarginPercent: 15 as number | null, quoteValidityDays: 30,
    approvalThreshold: null, legalName: "Acme Pvt Ltd", address: null, email: null, phone: null, taxId: null,
  };
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let rfq: RfqDetailDto;
  let rep: { authorization: string };

  const req = (method: "GET" | "POST" | "PUT", url: string, payload?: object, headers = {}) => t.app.inject({ method, url, payload, headers });
  const importCsv = (csv: string) => req("POST", "/v1/products/import", { csv });
  const product = async (sku: string) => (await t.db.select().from(products).where(eq(products.sku, sku)))[0]!;

  beforeEach(async () => {
    const item = (description: string) => ({ description, productCode: null, quantity: 10, unit: "pcs", specs: [], targetPrice: null });
    t = await createTestApp(fakeExtractor(() => ({ ...sampleRfq, missingInfo: [], lineItems: [item("bolt"), item("nut")] })));
    await t.db.insert(memberships).values({ userId: REP, organizationId: DEMO_ORG_ID, role: "sales_rep" });
    rep = { authorization: `Bearer ${await signToken({ sub: REP })}` };
    expect((await importCsv("sku,name,unit,price,cost,currency\nB-1,Bolt,pcs,100,70.5,INR\nN-1,Nut,pcs,50,40,INR")).statusCode).toBe(200);
    expect((await req("PUT", "/v1/settings", SETTINGS)).statusCode).toBe(200);
    rfq = (await req("POST", "/v1/rfqs/extract", { text: "rfq" })).json();
  });
  afterEach(() => t.close());

  /** Made by the sales rep, who can't see costs. */
  const quote = async (): Promise<QuoteDetailDto> => {
    const { updatedAt, customer, rfqReference, requestedDeliveryDate, deliveryLocation, currency, paymentTerms, notes, missingInfo, items } = rfq;
    await req("PUT", `/v1/rfqs/${rfq.id}/review`, {
      updatedAt, confirm: true, customer, rfqReference, requestedDeliveryDate, deliveryLocation, currency, paymentTerms, notes, missingInfo, items,
    });
    for (const [i, sku] of ["B-1", "N-1"].entries()) {
      const res = await req("PUT", `/v1/rfqs/${rfq.id}/matches/${rfq.items[i]!.id}`, { productId: (await product(sku)).id }, rep);
      expect(res.body).not.toContain('"cost"');
    }
    const res = await req("POST", `/v1/rfqs/${rfq.id}/quotes`, undefined, rep);
    expect(res.statusCode).toBe(201);
    return res.json();
  };
  const body = (q: QuoteDetailDto, change: Record<string, unknown>[] = []) => ({
    updatedAt: q.current.updatedAt, validUntil: q.current.validUntil, deliveryEstimate: null, paymentTerms: null, notes: null, exclusions: null,
    charges: [],
    lines: q.current.lines.map(({ rfqItemId, productId, sku, description, unit, quantity, unitPrice, discountPercent, taxRate }, i) => ({
      rfqItemId, productId, sku, description, unit, quantity, unitPrice, discountPercent, taxRate, ...change[i],
    })),
  });
  const save = async (q: QuoteDetailDto, ...change: Record<string, unknown>[]): Promise<QuoteDetailDto> => {
    const res = await req("PUT", `/v1/quotes/${q.id}/draft`, body(q, change), rep);
    expect(res.statusCode).toBe(200);
    return res.json();
  };
  const costs = async (id: string, query = ""): Promise<QuoteCostsDto> => (await req("GET", `/v1/quotes/${id}/costs${query}`)).json();

  it("whoever can edit the catalogue or the settings can see costs", () => {
    for (const role of ROLES) if (can(role, "editCatalogue") || can(role, "manageSettings")) expect(can(role, "viewCosts")).toBe(true);
    expect(can("sales_rep", "viewCosts")).toBe(false);
    expect(can("viewer", "viewCosts")).toBe(false);
  });

  it("never shows a cost, margin or the minimum to a role without permission", async () => {
    const q = await quote();
    const { id } = await product("B-1");
    const seen = await Promise.all([
      req("GET", "/v1/products", undefined, rep),
      req("GET", `/v1/products/${id}`, undefined, rep),
      req("GET", `/v1/rfqs/${rfq.id}/matches`, undefined, rep),
      req("GET", "/v1/settings", undefined, rep),
      req("GET", `/v1/quotes/${q.id}`, undefined, rep),
      req("POST", `/v1/quotes/${q.id}/price`, { lines: body(q).lines, charges: [] }, rep),
      req("GET", `/v1/rfqs/${rfq.id}/activity`, undefined, rep),
    ]);
    for (const res of seen) {
      expect(res.statusCode).toBe(200);
      expect(res.body).not.toMatch(/"cost"|unitCost|minMargin|marginPercent|70\.5/);
    }
    expect(seen[5]!.json().costs).toBeNull();
    expect((await req("GET", `/v1/quotes/${q.id}/costs`, undefined, rep)).statusCode).toBe(403);
    // Not even the owner's copy of the quote carries them, since it feeds the customer's PDF and email.
    expect((await req("GET", `/v1/quotes/${q.id}`)).body).not.toMatch(/unitCost|marginPercent|70\.5/);
    expect((await req("GET", `/v1/products/${id}`)).json().cost).toBe(70.5);
    expect((await req("GET", "/v1/settings")).json().minMarginPercent).toBe(15);
  });

  it("asks for approval below the minimum margin, without saying what the cost is", async () => {
    const q = await quote();
    expect(q.current.approval.reasons).toEqual([]);
    expect(await costs(q.id)).toEqual({
      lines: [
        { unitCost: 70.5, cost: 705, margin: 295, marginPercent: 29.5, belowMinimum: false },
        { unitCost: 40, cost: 400, margin: 100, marginPercent: 20, belowMinimum: false },
      ],
      totals: { net: 1500, cost: 1105, margin: 395, marginPercent: 26.33, linesWithoutMargin: 0 },
      minMarginPercent: 15,
    });
    const low = await save(q, {}, { discountPercent: 10 });
    expect(low.current.approval.reasons).toEqual(["Line 2: margin below the minimum"]);
    expect((await costs(q.id)).lines[1]).toMatchObject({ marginPercent: 11.11, belowMinimum: true });
    const issue = await req("POST", `/v1/quotes/${q.id}/issue`, { updatedAt: low.current.updatedAt }, rep);
    expect(issue.json().error.code).toBe("APPROVAL_REQUIRED");
    const preview = await req("POST", `/v1/quotes/${q.id}/price`, { lines: body(low).lines, charges: [] });
    expect(preview.json()).toMatchObject({ approvalReasons: ["Line 2: margin below the minimum"], costs: { totals: { cost: 1105 } } });

    await req("PUT", "/v1/settings", { ...SETTINGS, minMarginPercent: null });
    expect((await req("GET", `/v1/quotes/${q.id}`)).json().current.approval.reasons).toEqual([]);
  });

  it("can't be dodged by changing the unit, dropping the product or sending a cost", async () => {
    let q = await quote();
    q = await save(q, { unit: "box", unitPrice: 1, unitCost: 0 }, { productId: null, unitPrice: 1 });
    expect(q.current.approval.reasons).toEqual(["Lines 1, 2: cost not known, so the margin can't be checked"]);
    expect((await costs(q.id)).totals.linesWithoutMargin).toBe(2);
    q = await save(q, { unit: "pcs", unitPrice: 1, unitCost: 0 });
    expect(q.current.approval.reasons[0]).toBe("Line 1: margin below the minimum");
  });

  it("keeps the cost a version was made with", async () => {
    const q = await quote();
    const issued: QuoteDetailDto = (await req("POST", `/v1/quotes/${q.id}/issue`, { updatedAt: q.current.updatedAt }, rep)).json();
    expect(issued.current.status).toBe("issued");
    await importCsv("sku,name,unit,price,cost,currency\nB-1,Bolt,pcs,100,90,INR");
    const v2: QuoteDetailDto = (await req("POST", `/v1/quotes/${q.id}/versions`, undefined, rep)).json();
    expect((await costs(q.id)).lines[0]!.unitCost).toBe(70.5);
    await save(v2);
    expect((await costs(q.id)).lines[0]!.unitCost).toBe(90);
    expect((await costs(q.id, "?version=1")).lines[0]!.unitCost).toBe(70.5);
    expect((await req("GET", `/v1/quotes/${q.id}/costs?version=9`)).statusCode).toBe(404);
  });

  it("changes costs only when they are given", async () => {
    await importCsv("sku,name,unit,price,currency\nB-1,Bolt,pcs,110,INR");
    expect(await product("B-1")).toMatchObject({ price: 110, cost: 70.5 });
    const { id } = await product("B-1");
    const fields = { sku: "B-1", name: "Bolt", description: null, category: null, unit: "pcs", price: 110, currency: "INR", leadTimeDays: null, active: true };
    expect((await req("PUT", `/v1/products/${id}`, fields)).json().cost).toBe(70.5);
    expect((await req("PUT", `/v1/products/${id}`, { ...fields, cost: 71 })).json().cost).toBe(71);
    expect((await req("PUT", `/v1/products/${id}`, { ...fields, price: null, currency: null, cost: 71 })).statusCode).toBe(400);
    expect((await req("GET", "/v1/activity")).body).not.toMatch(/70\.5|"to":71/);
    await importCsv("sku,name,unit,price,cost,currency\nB-1,Bolt,pcs,110,,INR");
    expect((await product("B-1")).cost).toBeNull();
    expect((await importCsv("sku,name,unit,cost,currency\nB-1,Bolt,pcs,abc,INR")).json().error.details[0].message).toContain("cost");
  });
});
