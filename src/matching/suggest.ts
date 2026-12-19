import type { Db } from "../db/client.js";
import type { Embed } from "../products/service.js";
import type { Ranker, Ranking } from "./rank.js";
import { queryText, retrieve, type CatalogueProduct, type RequestedItem } from "./retrieve.js";

export interface Matcher {
  embed: Embed;
  ranker: Ranker;
}

export interface Suggestion {
  outcome: "match" | "ambiguous" | "none" | "unranked";
  source: "exact_sku" | "ai" | "search";
  /** Only set for outcome "match". */
  product: CatalogueProduct | null;
  confidence: "high" | "medium" | "low" | null;
  reason: string | null;
  /** Best first. For "ambiguous": exactly the products that fit. Otherwise the closest ones. */
  candidates: CatalogueProduct[];
}

const ITEMS_PER_CALL = 10;
const PARALLEL_CALLS = 3;
const ALTERNATIVES = 5;

function fromRanking(r: Ranking, retrieved: CatalogueProduct[]): Suggestion {
  const rest = retrieved.filter((p) => !r.fits.includes(p));
  const outcome = r.fits.length === 0 ? "none" : r.fits.length === 1 ? "match" : "ambiguous";
  return {
    outcome,
    source: "ai",
    product: outcome === "match" ? r.fits[0]! : null,
    confidence: r.confidence,
    reason: r.reason,
    candidates: outcome === "ambiguous" ? r.fits : [...r.fits, ...rest].slice(0, ALTERNATIVES),
  };
}

/**
 * Suggests a product per item: exact SKU first, then search plus AI comparison.
 * Never throws because of the AI: without it, items get plain search results
 * ("unranked") and `error` says why.
 */
export async function suggest(
  db: Db,
  { embed, ranker }: Matcher,
  organizationId: string,
  items: RequestedItem[],
  totalTimeoutMs = 50_000,
) {
  const deadline = Date.now() + totalTimeoutMs;
  const usage = { aiItems: 0, inputTokens: 0, outputTokens: 0 };
  const errors = new Set<string>();
  const note = (err: unknown) => errors.add(err instanceof Error ? err.message : String(err));

  let vectors: number[][] | null = null;
  try {
    vectors = await embed(items.map(queryText), "RETRIEVAL_QUERY");
  } catch (err) {
    note(err);
  }
  const retrieved = await retrieve(db, organizationId, items, vectors);

  const suggestions = retrieved.map(({ exact, candidates }): Suggestion => {
    if (exact) {
      return {
        outcome: "match",
        source: "exact_sku",
        product: exact,
        confidence: "high",
        reason: "The customer's product code is this SKU.",
        candidates: [exact, ...candidates.filter((p) => p.id !== exact.id)].slice(0, ALTERNATIVES),
      };
    }
    return {
      // Finding nothing by words alone doesn't prove that nothing fits.
      outcome: candidates.length || !vectors ? "unranked" : "none",
      source: "search",
      product: null,
      confidence: null,
      reason: null,
      candidates: candidates.slice(0, ALTERNATIVES),
    };
  });

  const toRank = suggestions.flatMap((s, i) => (s.outcome === "unranked" && s.candidates.length ? [i] : []));
  usage.aiItems = toRank.length;
  const batches: number[][] = [];
  for (let i = 0; i < toRank.length; i += ITEMS_PER_CALL) batches.push(toRank.slice(i, i + ITEMS_PER_CALL));

  const worker = async () => {
    for (let batch = batches.shift(); batch; batch = batches.shift()) {
      const input = batch.map((i) => ({ item: items[i]!, candidates: retrieved[i]!.candidates }));
      try {
        const res = await ranker.rank(input, {
          apiRetries: 3,
          callTimeoutMs: 20_000,
          totalTimeoutMs: deadline - Date.now(),
        });
        usage.inputTokens += res.inputTokens;
        usage.outputTokens += res.outputTokens;
        batch.forEach((i, n) => {
          const ranking = res.rankings[n];
          if (ranking) suggestions[i] = fromRanking(ranking, retrieved[i]!.candidates);
          else note("the model gave no usable answer for some items");
        });
      } catch (err) {
        note(err);
      }
    }
  };
  await Promise.all(Array.from({ length: PARALLEL_CALLS }, worker));
  return { suggestions, usage, error: errors.size ? [...errors].join("; ").slice(0, 1000) : null };
}
