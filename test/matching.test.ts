import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { itemMatches, matchRuns, organizations, products, rfqs } from "../src/db/schema.js";
import { buildRankPrompt, readRanking, type RankInput, type Ranking } from "../src/matching/rank.js";
import type { ItemMatchDto, RfqMatchesDto } from "../src/matching/schemas.js";
import type { RfqDetailDto } from "../src/rfqs/schemas.js";
import { embedPending } from "../src/products/service.js";
import { createTestApp, fakeExtractor, fakeMatcher, sampleRfq, TEST_USER_ID } from "./helpers/app.js";

const CATALOGUE = `sku,name,unit,active
BV-200-SS,Ball valve 2 inch stainless,pcs,
BV-200-BR,Ball valve 2 inch brass,pcs,
HB-M10,Hex bolt M10,pcs,
OLD-1,Ball valve 2 inch old,pcs,no`;
const line = (description: string, productCode: string | null = null) => ({
  description, productCode, quantity: 5, unit: "pcs", specs: [], targetPrice: null,
});

/** What the fake AI says fits, by item description. */
let fits: Record<string, string[]>;
let aiDown: boolean;
let matcher: ReturnType<typeof fakeMatcher>;
let t: Awaited<ReturnType<typeof createTestApp>>;
let rfq: RfqDetailDto;

beforeEach(async () => {
  fits = {};
  aiDown = false;
  matcher = fakeMatcher((input) => {
    if (aiDown) throw new Error("overloaded");
    return input.map(({ item, candidates }): Ranking => ({
      fits: candidates.filter((p) => fits[item.description]?.includes(p.sku)),
      reason: "Because.",
      confidence: "high",
    }));
  });
  t = await createTestApp(
    fakeExtractor(() => ({
      ...sampleRfq,
      lineItems: [line("steel ball valve", "bv-200-ss"), line("ball valve 2 inch"), line("hex bolt"), line("laptop valve")],
    })),
    matcher,
  );
  await t.app.inject({ method: "POST", url: "/v1/products/import", payload: { csv: CATALOGUE } });
  await embedPending(t.db, matcher.embed);
  rfq = (await t.app.inject({ method: "POST", url: "/v1/rfqs/extract", payload: { text: "rfq" } })).json();
});
afterEach(() => t.close());

const review = async (change: Partial<RfqDetailDto> = {}, confirm = true) => {
  const { updatedAt, customer, rfqReference, requestedDeliveryDate, deliveryLocation, currency, paymentTerms, notes, missingInfo, items } =
    { ...rfq, ...change };
  const res = await t.app.inject({
    method: "PUT",
    url: `/v1/rfqs/${rfq.id}/review`,
    payload: { updatedAt, confirm, customer, rfqReference, requestedDeliveryDate, deliveryLocation, currency, paymentTerms, notes, missingInfo, items },
  });
  expect(res.statusCode).toBe(200);
  rfq = res.json();
};
const url = (suffix = "") => `/v1/rfqs/${rfq.id}/matches${suffix}`;
const run = () => t.app.inject({ method: "POST", url: url() });
const get = async (): Promise<RfqMatchesDto> => (await t.app.inject({ method: "GET", url: url() })).json();
const decide = (n: number, productId: string | null) =>
  t.app.inject({ method: "PUT", url: url(`/${rfq.items[n]!.id}`), payload: { productId } });
const idOf = async (sku: string) => (await t.db.select().from(products).where(eq(products.sku, sku)))[0]!.id;
const brief = (m: ItemMatchDto) => [m.status, m.outcome, m.source, m.product?.sku ?? null];

describe("matching", () => {
  it("needs confirmed details", async () => {
    expect((await get()).items.map((m) => m.status)).toEqual(Array(4).fill("unmatched"));
    expect((await run()).json().error.code).toBe("NOT_CONFIRMED");
    expect((await decide(0, null)).json().error.code).toBe("NOT_CONFIRMED");
  });

  it("uses exact SKUs without AI, and AI for the rest", async () => {
    fits = { "ball valve 2 inch": ["BV-200-SS", "BV-200-BR"], "hex bolt": ["HB-M10"] };
    await review();
    const res = await run();
    expect(res.statusCode).toBe(200);
    const { items, aiUnavailable }: RfqMatchesDto = res.json();
    expect(aiUnavailable).toBe(false);
    expect(items.map(brief)).toEqual([
      ["suggested", "match", "exact_sku", "BV-200-SS"],
      ["suggested", "ambiguous", "ai", null],
      ["suggested", "match", "ai", "HB-M10"],
      ["suggested", "none", "ai", null],
    ]);
    expect(items[1]!.candidates.map((p) => p.sku).sort()).toEqual(["BV-200-BR", "BV-200-SS"]);
    expect(matcher.calls.flat().map((c) => c.item.description)).not.toContain("steel ball valve");
    expect(matcher.calls.flat().flatMap((c) => c.candidates.map((p) => p.sku))).not.toContain("OLD-1");
    expect(await t.db.select().from(matchRuns)).toMatchObject([{ itemCount: 3, inputTokens: 100, error: null }]);
    expect(await get()).toEqual(res.json());
  });

  it("falls back to search results when the AI is down, then recovers", async () => {
    await review();
    aiDown = true;
    const down: RfqMatchesDto = (await run()).json();
    expect(down.aiUnavailable).toBe(true);
    expect(brief(down.items[0]!)).toEqual(["suggested", "match", "exact_sku", "BV-200-SS"]);
    expect(brief(down.items[2]!)).toEqual(["suggested", "unranked", "search", null]);
    expect(down.items[2]!.candidates[0]!.sku).toBe("HB-M10");

    matcher.embed = () => Promise.reject(new Error("quota"));
    const wordsOnly: RfqMatchesDto = (await run()).json();
    expect(wordsOnly.items[2]!.candidates[0]!.sku).toBe("HB-M10");

    aiDown = false;
    const partial: RfqMatchesDto = (await run()).json(); // the comparison works, but the search was incomplete
    expect(partial.aiUnavailable).toBe(true);

    matcher.embed = fakeMatcher().embed;
    fits = { "hex bolt": ["HB-M10"] };
    const up: RfqMatchesDto = (await run()).json();
    expect(brief(up.items[2]!)).toEqual(["suggested", "match", "ai", "HB-M10"]);
    expect(up.aiUnavailable).toBe(false);
  });

  it("doesn't claim that nothing fits when only word search worked", async () => {
    await review({ items: [{ ...rfq.items[3]!, description: "laptop" }] });
    matcher.embed = () => Promise.reject(new Error("quota"));
    const down: RfqMatchesDto = (await run()).json();
    expect(brief(down.items[0]!)).toEqual(["suggested", "unranked", "search", null]);
    expect(down).toMatchObject({ aiUnavailable: true, productsNotIndexed: 0 });
    await t.app.inject({ method: "POST", url: "/v1/products/import", payload: { csv: "sku,name,unit\nNEW,Nut,pcs" } });
    expect((await get()).productsNotIndexed).toBe(1);
  });

  it("records decisions, lets people change them, and never overwrites them", async () => {
    fits = { "hex bolt": ["HB-M10"] };
    await review();
    await run();
    expect((await decide(2, await idOf("BV-200-BR"))).json().items[2]).toMatchObject({
      status: "accepted", product: { sku: "BV-200-BR" }, outcome: "match",
    });
    await decide(0, null);
    await run();
    const { items } = await get();
    expect(brief(items[0]!)).toEqual(["no_match", "match", "exact_sku", null]);
    expect(items[2]!.product!.sku).toBe("BV-200-BR");
    const [row] = await t.db.select().from(itemMatches).where(eq(itemMatches.rfqItemId, rfq.items[2]!.id));
    expect(row).toMatchObject({ suggestedProductId: await idOf("HB-M10"), decidedBy: TEST_USER_ID });
    expect((await decide(2, await idOf("HB-M10"))).json().items[2].product.sku).toBe("HB-M10");
    expect((await decide(3, await idOf("HB-M10"))).statusCode).toBe(200);
  });

  it("drops the match when an item is reworded, but not for a new quantity", async () => {
    await review();
    for (const n of [0, 1, 2]) await decide(n, await idOf("HB-M10"));
    const [a, b, c, d] = rfq.items;
    await review({ items: [{ ...a!, quantity: 99, targetPrice: 3 }, { ...b!, description: "ball valve 3 inch" }, c!, d!] });
    expect((await get()).items.map((m) => m.status)).toEqual(["accepted", "unmatched", "accepted", "unmatched"]);
  });

  it("refuses inactive, unknown and foreign products and items", async () => {
    await review();
    expect((await decide(0, await idOf("OLD-1"))).json().error.code).toBe("PRODUCT_INACTIVE");
    expect((await decide(0, randomUUID())).statusCode).toBe(404);
    const [org] = await t.db.insert(organizations).values({ name: "Other" }).returning();
    const [foreign] = await t.db
      .insert(products)
      .values({ organizationId: org!.id, sku: "bv-200-ss", skuKey: "BV-200-SS", name: "x", unit: "pcs", searchText: "hex bolt" })
      .returning();
    expect((await decide(0, foreign!.id)).statusCode).toBe(404);
    const { items }: RfqMatchesDto = (await run()).json();
    expect(items.flatMap((m) => m.candidates.map((p) => p.id))).not.toContain(foreign!.id);
    const unknown = await t.app.inject({ method: "PUT", url: url(`/${randomUUID()}`), payload: { productId: null } });
    expect(unknown.statusCode).toBe(404);

    await t.db.update(rfqs).set({ organizationId: org!.id }).where(eq(rfqs.id, rfq.id));
    expect((await t.app.inject({ method: "GET", url: url() })).statusCode).toBe(404);
    expect((await run()).statusCode).toBe(404);
    expect((await decide(0, null)).statusCode).toBe(404);
  });

  it("asks for products when the catalogue is empty", async () => {
    await review();
    await t.db.update(products).set({ active: false });
    const res = await run();
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("NO_PRODUCTS");
  });
});

describe("ranking answers", () => {
  const input = [
    { item: line("bolt"), candidates: [{ sku: "A-1", name: "Bolt A", price: 12.34 }, { sku: "B-2", name: "Bolt B" }] },
  ] as unknown as RankInput;
  const answer = (r: object) => JSON.stringify({ results: [{ item: 1, reason: "ok", fits: [1], confidence: "high", ...r }] });

  it("accepts only candidates that were offered", () => {
    expect(readRanking(input, answer({ fits: [2, 2] }))[0]!.fits.map((p) => p.sku)).toEqual(["B-2"]);
    for (const bad of [answer({ fits: [3] }), answer({ fits: [0] }), answer({ item: 2 }), "{}", "no json", undefined]) {
      expect(readRanking(input, bad)).toEqual([null]);
    }
  });
  it("replaces candidate numbers with SKUs", () => {
    expect(readRanking(input, answer({ reason: "Candidates 1 and 2 are bolts." }))[0]!.reason).toBe("A-1 and B-2 are bolts.");
    expect(readRanking(input, answer({ reason: "The second candidate fits." }))[0]!.reason).toBe("B-2 fits.");
  });
  it("never sends prices to the model", () => {
    expect(buildRankPrompt(input)).not.toContain("12.34");
  });
});
