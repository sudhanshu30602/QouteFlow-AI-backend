import { and, asc, eq, getTableColumns, gt, isNull, sql, type SQL } from "drizzle-orm";
import type { z } from "zod";
import type { EmbedTask } from "../ai/embed.js";
import { diff, record } from "../audit/record.js";
import type { Db } from "../db/client.js";
import { products } from "../db/schema.js";
import { NotFoundError } from "../rfqs/service.js";
import type { ProductDto, ProductInput, ProductQuery } from "./schemas.js";
import { normaliseText, productSearchText, skuKey } from "./text.js";

/** Injected so tests and evals can swap it. */
export type Embed = (texts: string[], task: EmbedTask) => Promise<number[][]>;

export class DuplicateSkuError extends Error {
  constructor(sku: string) {
    super(`Another product already has the SKU ${sku}`);
    this.name = "DuplicateSkuError";
  }
}

const toRow = (input: ProductInput) => ({
  ...input,
  skuKey: skuKey(input.sku),
  searchText: productSearchText(input),
});

/** Leaves the cost out unless asked, so a new use of it can't show costs by accident. */
export const toProductDto = (p: Omit<typeof products.$inferSelect, "embedding">, showCost = false): ProductDto => ({
  id: p.id,
  sku: p.sku,
  name: p.name,
  description: p.description,
  category: p.category,
  unit: p.unit,
  price: p.price,
  ...(showCost && { cost: p.cost }),
  currency: p.currency,
  leadTimeDays: p.leadTimeDays,
  active: p.active,
  updatedAt: p.updatedAt.toISOString(),
});

/** Everything but the vector, which is large and never shown. */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
const { embedding: _, ...columns } = getTableColumns(products);
export const productColumns = columns;

/** Drops the embedding only when the embedded text really changed. */
const keptEmbedding = (searchText: SQL | string) =>
  sql`case when ${products.searchText} = ${searchText} then ${products.embedding} end`;

export async function createProduct(db: Db, organizationId: string, userId: string, input: ProductInput): Promise<ProductDto> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .insert(products)
      .values({ organizationId, ...toRow(input) })
      .onConflictDoNothing({ target: [products.organizationId, products.skuKey] })
      .returning(productColumns);
    if (!row) throw new DuplicateSkuError(input.sku);
    await record(tx, { organizationId, actorId: userId, action: "product.created", entity: "product", entityId: row.id });
    return toProductDto(row, true);
  });
}

export async function updateProduct(
  db: Db,
  organizationId: string,
  userId: string,
  id: string,
  input: ProductInput,
): Promise<ProductDto> {
  const values = toRow(input);
  const [taken] = await db
    .select({ id: products.id })
    .from(products)
    .where(and(eq(products.organizationId, organizationId), eq(products.skuKey, values.skuKey)));
  if (taken && taken.id !== id) throw new DuplicateSkuError(input.sku);
  return db.transaction(async (tx) => {
    const [before] = await tx
      .select(productColumns)
      .from(products)
      .where(and(eq(products.organizationId, organizationId), eq(products.id, id)))
      .for("update");
    if (!before) throw new NotFoundError("Product");
    const [row] = await tx
      .update(products)
      .set({ ...values, embedding: keptEmbedding(values.searchText) })
      .where(eq(products.id, id))
      .returning(productColumns);
    const changes = diff(before, input);
    if (changes.length) await record(tx, { organizationId, actorId: userId, action: "product.updated", entity: "product", entityId: id, changes });
    return toProductDto(row!, true);
  });
}

export async function getProduct(db: Db, organizationId: string, id: string, showCost = false): Promise<ProductDto> {
  const [row] = await db
    .select(productColumns)
    .from(products)
    .where(and(eq(products.organizationId, organizationId), eq(products.id, id)));
  if (!row) throw new NotFoundError("Product");
  return toProductDto(row, showCost);
}

export async function listProducts(
  db: Db,
  organizationId: string,
  { q, active, limit, after }: z.infer<typeof ProductQuery>,
  showCost = false,
) {
  const words = q ? normaliseText(q).split(" ") : [];
  const rows = await db
    .select(productColumns)
    .from(products)
    .where(
      and(
        eq(products.organizationId, organizationId),
        active === undefined ? undefined : eq(products.active, active === "true"),
        after === undefined ? undefined : gt(products.skuKey, after),
        ...words.map((w) =>
          // A number must match as a whole: 2 is not 1/2, 25 or 2.5.
          /^\d+(\.\d+)?$/.test(w)
            ? sql`${products.searchText} ~ ${`(^|[^0-9./])${w.replace(".", "\\.")}($|[^0-9./]|[./]($|[^0-9]))`}`
            : sql`strpos(${products.searchText}, ${w}) > 0`,
        ),
      ),
    )
    .orderBy(asc(products.skuKey))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  return { items: page.map((p) => toProductDto(p, showCost)), nextCursor: rows.length > limit ? page.at(-1)!.skuKey : null };
}

/** Adds new SKUs and overwrites existing ones. Products missing from the file are left alone. */
export async function importProducts(db: Db, organizationId: string, userId: string | null, inputs: ProductInput[]) {
  return db.transaction(async (tx) => {
    const rows = await tx
      .insert(products)
      .values(inputs.map((input) => ({ organizationId, ...toRow(input) })))
      .onConflictDoUpdate({
        target: [products.organizationId, products.skuKey],
        set: {
          sku: sql`excluded.sku`,
          name: sql`excluded.name`,
          description: sql`excluded.description`,
          category: sql`excluded.category`,
          unit: sql`excluded.unit`,
          price: sql`excluded.price`,
          // A file without a cost column leaves the costs alone.
          ...(inputs.some((i) => i.cost !== undefined) && { cost: sql`excluded.cost` }),
          currency: sql`excluded.currency`,
          leadTimeDays: sql`excluded.lead_time_days`,
          active: sql`excluded.active`,
          searchText: sql`excluded.search_text`,
          embedding: keptEmbedding(sql`excluded.search_text`),
          updatedAt: new Date(),
        },
      })
      .returning({ created: sql<boolean>`(xmax = 0)` });
    const created = rows.filter((r) => r.created).length;
    const counts = { created, updated: rows.length - created };
    await record(tx, {
      organizationId, actorId: userId, action: "product.imported", entity: "organization", entityId: organizationId, details: counts,
    });
    return counts;
  });
}

/**
 * Computes missing embeddings, at most `limit`. The server runs this every minute, so saving
 * a product never waits for, or fails because of, the AI. Gemini's free tier embeds 100 texts
 * per minute; the default leaves half of that for matching.
 */
export async function embedPending(
  db: Db,
  embed: Embed,
  { organizationId, limit = 50 }: { organizationId?: string; limit?: number } = {},
): Promise<number> {
  const pending = await db
    .select({ id: products.id, searchText: products.searchText })
    .from(products)
    .where(
      and(
        isNull(products.embedding),
        eq(products.active, true),
        organizationId ? eq(products.organizationId, organizationId) : undefined,
      ),
    )
    .limit(limit);
  if (!pending.length) return 0;
  const vectors = await embed(pending.map((p) => p.searchText), "RETRIEVAL_DOCUMENT");
  await db.transaction(async (tx) => {
    for (const [i, p] of pending.entries()) {
      await tx
        .update(products)
        // updatedAt stays: nothing the user can see has changed.
        .set({ embedding: vectors[i]!, updatedAt: sql`${products.updatedAt}` })
        // Skip if the text changed meanwhile; the next run embeds the new one.
        .where(and(eq(products.id, p.id), eq(products.searchText, p.searchText)));
    }
  });
  return pending.length;
}
