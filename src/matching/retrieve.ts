import { and, eq, inArray, sql, type SQL } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { products } from "../db/schema.js";
import { productColumns } from "../products/service.js";
import { compactSku, normaliseText, skuKey } from "../products/text.js";

export interface RequestedItem {
  description: string;
  productCode: string | null;
  unit: string | null;
  specs: string[];
}

export type CatalogueProduct = Omit<typeof products.$inferSelect, "embedding">;

export interface Retrieved {
  /** The product whose SKU the customer wrote (ignoring case). Beats any search result. */
  exact: CatalogueProduct | null;
  /** Best first. */
  candidates: CatalogueProduct[];
}

const PER_SEARCH = 15;
export const CANDIDATES = 10;

export const queryText = (item: RequestedItem) =>
  normaliseText([item.description, ...item.specs, item.productCode].filter(Boolean).join(". "));

/** postgres-js returns the rows themselves, PGlite wraps them. */
async function rows<T>(db: Db, query: SQL): Promise<T[]> {
  const res = (await db.execute(query)) as unknown;
  return (Array.isArray(res) ? res : (res as { rows: unknown[] }).rows) as T[];
}

/**
 * Finds likely products for each item among the organization's active ones.
 * Word search catches codes and sizes, vectors catch synonyms; the two rankings
 * are merged with reciprocal rank fusion, which needs no score calibration.
 * Pass vectors = null to search by words only.
 */
export async function retrieve(
  db: Db,
  organizationId: string,
  items: RequestedItem[],
  vectors: number[][] | null,
  { words = true, limit = CANDIDATES }: { words?: boolean; limit?: number } = {},
): Promise<Retrieved[]> {
  if (!items.length) return [];
  const scope = sql`p.organization_id = ${organizationId} and p.active`;
  type Hit = { i: number; id: string };

  const queries = JSON.stringify(items.map((item, i) => ({ i, q: queryText(item) })));
  const byWords = words
    ? await rows<Hit>(
        db,
        sql`select q.i, hit.id
            from jsonb_to_recordset(${queries}::text::jsonb) as q(i int, q text)
            cross join lateral (select replace(plainto_tsquery('english', q.q)::text, '&', '|')::tsquery as query) t
            cross join lateral (
              select p.id, ts_rank(to_tsvector('english', p.search_text), t.query) as score
              from products p
              where ${scope} and to_tsvector('english', p.search_text) @@ t.query
              order by score desc, p.sku_key limit ${PER_SEARCH}
            ) hit
            order by q.i, hit.score desc`,
      )
    : [];

  const embedded = vectors && JSON.stringify(vectors.map((v, i) => ({ i, v: JSON.stringify(v) })));
  const byMeaning = embedded
    ? await rows<Hit>(
        db,
        sql`select q.i, hit.id
            from jsonb_to_recordset(${embedded}::text::jsonb) as q(i int, v text)
            cross join lateral (
              select p.id, p.embedding <=> q.v::vector as distance
              from products p
              where ${scope} and p.embedding is not null
              order by distance limit ${PER_SEARCH}
            ) hit
            order by q.i, hit.distance`,
      )
    : [];

  const codes = items.map((item) => item.productCode?.trim() || null);
  const compactCodes = [...new Set(codes.flatMap((c) => (c ? [compactSku(c)] : [])))].filter(Boolean);
  const byCode = compactCodes.length
    ? await db
        .select({ id: products.id, skuKey: products.skuKey })
        .from(products)
        .where(
          and(
            eq(products.organizationId, organizationId),
            eq(products.active, true),
            inArray(sql`regexp_replace(${products.skuKey}, '[[:space:]_/-]', '', 'g')`, compactCodes),
          ),
        )
    : [];

  const ids = [...new Set([...byWords, ...byMeaning, ...byCode].map((h) => h.id))];
  const found = ids.length ? await db.select(productColumns).from(products).where(inArray(products.id, ids)) : [];
  const byId = new Map(found.map((p) => [p.id, p]));

  return items.map((_, i) => {
    const scores = new Map<string, number>();
    const add = (id: string, score: number) => scores.set(id, (scores.get(id) ?? 0) + score);
    for (const hits of [byWords, byMeaning]) {
      hits.filter((h) => h.i === i).forEach((h, rank) => add(h.id, 1 / (60 + rank)));
    }
    const code = codes[i];
    const sameCode = code ? byCode.filter((p) => compactSku(p.skuKey) === compactSku(code)) : [];
    sameCode.forEach((p) => add(p.id, 1)); // same code, other separators: always the first candidate
    const exact = code ? sameCode.find((p) => p.skuKey === skuKey(code)) : undefined;
    return {
      exact: (exact && byId.get(exact.id)) ?? null,
      candidates: [...scores]
        .sort((a, b) => b[1] - a[1])
        .slice(0, limit)
        .flatMap(([id]) => byId.get(id) ?? []),
    };
  });
}
