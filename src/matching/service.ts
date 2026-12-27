import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { EMBEDDING_MODEL } from "../ai/embed.js";
import { record } from "../audit/record.js";
import type { Db } from "../db/client.js";
import { itemMatches, matchRuns, products, rfqItems, rfqs } from "../db/schema.js";
import { productColumns, toProductDto } from "../products/service.js";
import { NotFoundError } from "../rfqs/service.js";
import type { ItemMatchDto, RfqMatchesDto } from "./schemas.js";
import { suggest, type Matcher } from "./suggest.js";

export class MatchError extends Error {
  constructor(
    public readonly statusCode: 409 | 422,
    public readonly code: "NOT_CONFIRMED" | "CONFLICT" | "NO_PRODUCTS" | "PRODUCT_INACTIVE",
    message: string,
  ) {
    super(message);
    this.name = "MatchError";
  }
}

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** Matching works on confirmed details only, so people never match text that is about to change. */
async function confirmedRfq(db: Db | Tx, organizationId: string, id: string, lock = false) {
  const query = db
    .select({ status: rfqs.status, updatedAt: rfqs.updatedAt })
    .from(rfqs)
    .where(and(eq(rfqs.id, id), eq(rfqs.organizationId, organizationId)));
  const [rfq] = await (lock ? query.for("update") : query);
  if (!rfq) throw new NotFoundError("RFQ");
  if (rfq.status !== "reviewed") {
    throw new MatchError(409, "NOT_CONFIRMED", "Confirm the RFQ details before matching products");
  }
  return rfq;
}

export async function getMatches(db: Db, organizationId: string, rfqId: string): Promise<RfqMatchesDto> {
  const [rfq] = await db
    .select({ id: rfqs.id })
    .from(rfqs)
    .where(and(eq(rfqs.id, rfqId), eq(rfqs.organizationId, organizationId)));
  if (!rfq) throw new NotFoundError("RFQ");

  const rows = await db
    .select({ itemId: rfqItems.id, match: itemMatches })
    .from(rfqItems)
    .leftJoin(itemMatches, eq(itemMatches.rfqItemId, rfqItems.id))
    .where(eq(rfqItems.rfqId, rfqId))
    .orderBy(asc(rfqItems.position));
  const ids = new Set(
    rows.flatMap(({ match: m }) => (m ? [m.productId, m.suggestedProductId, ...m.candidateIds] : [])),
  );
  const wanted = [...ids].filter((id) => id !== null);
  const found = wanted.length
    ? await db
        .select(productColumns)
        .from(products)
        .where(and(eq(products.organizationId, organizationId), inArray(products.id, wanted)))
    : [];
  const byId = new Map(found.map((p) => [p.id, toProductDto(p)]));
  const [run] = await db
    .select({ error: matchRuns.error })
    .from(matchRuns)
    .where(eq(matchRuns.rfqId, rfqId))
    .orderBy(desc(matchRuns.createdAt))
    .limit(1);

  const productsNotIndexed = await db.$count(
    products,
    and(eq(products.organizationId, organizationId), eq(products.active, true), isNull(products.embedding)),
  );

  return {
    aiUnavailable: Boolean(run?.error) && rows.some(({ match: m }) => m?.status === "suggested" && m.source !== "exact_sku"),
    productsNotIndexed,
    items: rows.map(({ itemId, match: m }): ItemMatchDto => {
      if (!m) {
        return {
          itemId, status: "unmatched", product: null, outcome: null, source: null, confidence: null, reason: null, candidates: [],
        };
      }
      const productId = m.status === "suggested" ? m.suggestedProductId : m.productId;
      return {
        itemId,
        status: m.status,
        product: (productId && byId.get(productId)) || null,
        outcome: m.outcome,
        source: m.source,
        confidence: m.confidence,
        reason: m.reason,
        candidates: m.candidateIds.flatMap((id) => byId.get(id) ?? []).filter((p) => p.active),
      };
    }),
  };
}

/** Suggests products for every item a person hasn't decided on. Decisions are never touched. */
export async function runMatching(
  db: Db,
  matcher: Matcher,
  organizationId: string,
  userId: string,
  rfqId: string,
): Promise<RfqMatchesDto> {
  const started = Date.now();
  const rfq = await confirmedRfq(db, organizationId, rfqId);
  const [anyProduct] = await db
    .select({ id: products.id })
    .from(products)
    .where(and(eq(products.organizationId, organizationId), eq(products.active, true)))
    .limit(1);
  if (!anyProduct) throw new MatchError(422, "NO_PRODUCTS", "Add products to the catalogue first");

  const items = (
    await db
      .select({ item: rfqItems, status: itemMatches.status })
      .from(rfqItems)
      .leftJoin(itemMatches, eq(itemMatches.rfqItemId, rfqItems.id))
      .where(eq(rfqItems.rfqId, rfqId))
      .orderBy(asc(rfqItems.position))
  ).flatMap((r) => (r.status === null || r.status === "suggested" ? [r.item] : []));
  if (!items.length) return getMatches(db, organizationId, rfqId);

  // Products added in the last minutes may have no embedding yet; word search still finds them.
  const { suggestions, usage, error } = await suggest(db, matcher, organizationId, items);

  await db.transaction(async (tx) => {
    const now = await confirmedRfq(tx, organizationId, rfqId, true);
    if (now.updatedAt.getTime() !== rfq.updatedAt.getTime()) {
      throw new MatchError(409, "CONFLICT", "The RFQ was changed while products were being matched. Try again");
    }
    for (const [i, s] of suggestions.entries()) {
      const values = {
        outcome: s.outcome,
        source: s.source,
        suggestedProductId: s.product?.id ?? null,
        confidence: s.confidence,
        reason: s.reason,
        candidateIds: s.candidates.map((p) => p.id),
      };
      await tx
        .insert(itemMatches)
        .values({ rfqItemId: items[i]!.id, ...values })
        .onConflictDoUpdate({
          target: itemMatches.rfqItemId,
          set: { ...values, updatedAt: new Date() },
          // Someone may have decided while the AI was working.
          setWhere: sql`${itemMatches.status} = 'suggested'`,
        });
    }
    if (usage.aiItems || error) {
      await tx.insert(matchRuns).values({
        rfqId,
        model: matcher.ranker.info.model,
        embeddingModel: EMBEDDING_MODEL,
        promptVersion: matcher.ranker.info.promptVersion,
        itemCount: usage.aiItems,
        latencyMs: Date.now() - started,
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        error,
      });
    }
    await record(tx, {
      organizationId, actorId: userId, action: "match.suggested", entity: "rfq", entityId: rfqId, rfqId, details: { items: items.length },
    });
  });
  return getMatches(db, organizationId, rfqId);
}

/** Records a person's choice: a product, or null for "nothing in the catalogue fits". */
export async function decideMatch(
  db: Db,
  organizationId: string,
  userId: string,
  rfqId: string,
  itemId: string,
  productId: string | null,
): Promise<RfqMatchesDto> {
  await db.transaction(async (tx) => {
    await confirmedRfq(tx, organizationId, rfqId, true);
    const [item] = await tx
      .select({ id: rfqItems.id, position: rfqItems.position })
      .from(rfqItems)
      .where(and(eq(rfqItems.id, itemId), eq(rfqItems.rfqId, rfqId)));
    if (!item) throw new NotFoundError("Item");
    let sku: string | null = null;
    if (productId) {
      const [product] = await tx
        .select({ active: products.active, sku: products.sku })
        .from(products)
        .where(and(eq(products.id, productId), eq(products.organizationId, organizationId)));
      if (!product) throw new NotFoundError("Product");
      if (!product.active) throw new MatchError(422, "PRODUCT_INACTIVE", "This product is inactive and can't be quoted");
      sku = product.sku;
    }
    const decision = {
      status: productId ? ("accepted" as const) : ("no_match" as const),
      productId,
      decidedBy: userId,
      decidedAt: new Date(),
    };
    await tx
      .insert(itemMatches)
      .values({ rfqItemId: itemId, ...decision })
      .onConflictDoUpdate({ target: itemMatches.rfqItemId, set: { ...decision, updatedAt: new Date() } });
    await record(tx, {
      organizationId, actorId: userId, action: "match.decided", entity: "rfq", entityId: rfqId, rfqId, details: { item: item.position + 1, sku },
    });
  });
  return getMatches(db, organizationId, rfqId);
}
