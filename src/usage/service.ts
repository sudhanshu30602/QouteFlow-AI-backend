import { and, eq, gte, sql } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { extractionRuns, itemMatches, matchRuns, rfqItems, rfqs } from "../db/schema.js";
import type { RFQ } from "../extraction/schema.js";
import { sanitizeForStorage } from "../rfqs/service.js";
import type { AiUsageDto } from "./schemas.js";

/**
 * AI usage for one organization over the last `days` days: volume, failures, latency, tokens,
 * and how often people correct the AI. Everything comes from rows the app already writes
 * (extraction_runs, match_runs, item_matches, edits made in review).
 */

export interface TokenPrices {
  /** USD per million input tokens. */
  input: number;
  /** USD per million output tokens (thinking tokens are billed as output). */
  output: number;
}

const HEADER_FIELDS = [
  ["company", (r: RFQ) => r.customer.company, (row: typeof rfqs.$inferSelect) => row.customerCompany],
  ["contact", (r: RFQ) => r.customer.contactName, (row: typeof rfqs.$inferSelect) => row.customerContactName],
  ["email", (r: RFQ) => r.customer.email, (row: typeof rfqs.$inferSelect) => row.customerEmail],
  ["phone", (r: RFQ) => r.customer.phone, (row: typeof rfqs.$inferSelect) => row.customerPhone],
  ["reference", (r: RFQ) => r.rfqReference, (row: typeof rfqs.$inferSelect) => row.rfqReference],
  ["deliveryDate", (r: RFQ) => r.requestedDeliveryDate, (row: typeof rfqs.$inferSelect) => row.requestedDeliveryDate],
  ["deliveryLocation", (r: RFQ) => r.deliveryLocation, (row: typeof rfqs.$inferSelect) => row.deliveryLocation],
  ["currency", (r: RFQ) => r.currency, (row: typeof rfqs.$inferSelect) => row.currency],
  ["paymentTerms", (r: RFQ) => r.paymentTerms, (row: typeof rfqs.$inferSelect) => row.paymentTerms],
] as const;

const same = (a: string | number | null | undefined, b: string | number | null | undefined) =>
  (typeof a === "string" ? a.trim() || null : (a ?? null)) === (typeof b === "string" ? b.trim() || null : (b ?? null));
const round = (n: number | null, places: number) => (n === null ? null : Number(n.toFixed(places)));

export async function getAiUsage(
  db: Db,
  organizationId: string,
  days: number,
  prices: TokenPrices | null,
): Promise<AiUsageDto> {
  const since = new Date(Date.now() - days * 86_400_000);
  const inOrg = and(eq(rfqs.organizationId, organizationId), gte(extractionRuns.createdAt, since));

  // ---- Extraction and transcription runs
  const runStats = await db
    .select({
      kind: extractionRuns.kind,
      runs: sql<number>`count(*)::int`,
      failed: sql<number>`count(*) filter (where ${extractionRuns.status} = 'failed')::int`,
      p50: sql<number | null>`percentile_cont(0.5) within group (order by ${extractionRuns.latencyMs})`,
      p95: sql<number | null>`percentile_cont(0.95) within group (order by ${extractionRuns.latencyMs})`,
      inputTokens: sql<number>`coalesce(sum(${extractionRuns.inputTokens}), 0)::bigint`,
      outputTokens: sql<number>`coalesce(sum(${extractionRuns.outputTokens}), 0)::bigint`,
      thinkingTokens: sql<number>`coalesce(sum(${extractionRuns.thinkingTokens}), 0)::bigint`,
      retries: sql<number>`coalesce(sum(greatest(${extractionRuns.attempts} - 1, 0)), 0)::int`,
    })
    .from(extractionRuns)
    .innerJoin(rfqs, eq(rfqs.id, extractionRuns.rfqId))
    .where(inOrg)
    .groupBy(extractionRuns.kind);

  const [match] = await db
    .select({
      runs: sql<number>`count(*)::int`,
      items: sql<number>`coalesce(sum(${matchRuns.itemCount}), 0)::int`,
      degraded: sql<number>`count(*) filter (where ${matchRuns.error} is not null)::int`,
      p50: sql<number | null>`percentile_cont(0.5) within group (order by ${matchRuns.latencyMs})`,
      p95: sql<number | null>`percentile_cont(0.95) within group (order by ${matchRuns.latencyMs})`,
      inputTokens: sql<number>`coalesce(sum(${matchRuns.inputTokens}), 0)::bigint`,
      outputTokens: sql<number>`coalesce(sum(${matchRuns.outputTokens}), 0)::bigint`,
    })
    .from(matchRuns)
    .innerJoin(rfqs, eq(rfqs.id, matchRuns.rfqId))
    .where(and(eq(rfqs.organizationId, organizationId), gte(matchRuns.createdAt, since)));

  const daily = await db
    .select({
      day: sql<string>`to_char(date_trunc('day', ${extractionRuns.createdAt} at time zone 'UTC'), 'YYYY-MM-DD')`,
      succeeded: sql<number>`count(*) filter (where ${extractionRuns.status} = 'succeeded')::int`,
      failed: sql<number>`count(*) filter (where ${extractionRuns.status} = 'failed')::int`,
    })
    .from(extractionRuns)
    .innerJoin(rfqs, eq(rfqs.id, extractionRuns.rfqId))
    .where(and(inOrg, eq(extractionRuns.kind, "extract")))
    .groupBy(sql`1`)
    .orderBy(sql`1`);

  // ---- How often people correct the extraction (RFQs confirmed in the window)
  const reviewed = await db
    .select({ rfq: rfqs, output: extractionRuns.output })
    .from(rfqs)
    .innerJoin(
      extractionRuns,
      and(eq(extractionRuns.rfqId, rfqs.id), eq(extractionRuns.kind, "extract"), eq(extractionRuns.status, "succeeded")),
    )
    .where(and(eq(rfqs.organizationId, organizationId), eq(rfqs.status, "reviewed"), gte(rfqs.reviewedAt, since)));
  const latestOutput = new Map<string, { rfq: typeof rfqs.$inferSelect; output: RFQ }>();
  for (const r of reviewed) latestOutput.set(r.rfq.id, { rfq: r.rfq, output: r.output as RFQ }); // one succeeded run per RFQ in practice
  const items = latestOutput.size
    ? await db
        .select()
        .from(rfqItems)
        .where(sql`${rfqItems.rfqId} in (${sql.join([...latestOutput.keys()].map((id) => sql`${id}`), sql`, `)})`)
    : [];

  const fieldEdits = Object.fromEntries(HEADER_FIELDS.map(([name]) => [name, 0])) as Record<string, number>;
  let itemsExtracted = 0, itemsEdited = 0, itemsRemoved = 0, itemsAdded = 0, rfqsUntouched = 0;
  for (const { rfq, output } of latestOutput.values()) {
    const ai = sanitizeForStorage(output);
    let touched = false;
    for (const [name, fromAi, fromRow] of HEADER_FIELDS) {
      if (!same(fromAi(ai), fromRow(rfq))) {
        fieldEdits[name]!++;
        touched = true;
      }
    }
    const mine = items.filter((i) => i.rfqId === rfq.id);
    itemsExtracted += ai.lineItems.length;
    ai.lineItems.forEach((aiItem, index) => {
      const kept = mine.find((i) => i.extractedIndex === index);
      if (!kept) {
        itemsRemoved++;
        touched = true;
      } else if (
        !same(aiItem.description, kept.description) ||
        !same(round(aiItem.quantity, 3), kept.quantity) ||
        !same(aiItem.unit, kept.unit) ||
        !same(aiItem.productCode, kept.productCode)
      ) {
        itemsEdited++;
        touched = true;
      }
    });
    const added = mine.filter((i) => i.extractedIndex === null).length;
    itemsAdded += added;
    if (added) touched = true;
    if (!touched) rfqsUntouched++;
  }

  // ---- What people did with product suggestions (decided in the window)
  const [decisions] = await db
    .select({
      decided: sql<number>`count(*) filter (where ${itemMatches.status} <> 'suggested')::int`,
      acceptedAsSuggested: sql<number>`count(*) filter (where ${itemMatches.status} = 'accepted' and ${itemMatches.productId} = ${itemMatches.suggestedProductId})::int`,
      changed: sql<number>`count(*) filter (where ${itemMatches.suggestedProductId} is not null and (${itemMatches.status} = 'no_match' or (${itemMatches.status} = 'accepted' and ${itemMatches.productId} <> ${itemMatches.suggestedProductId})))::int`,
      choseFromSeveral: sql<number>`count(*) filter (where ${itemMatches.status} = 'accepted' and ${itemMatches.suggestedProductId} is null and ${itemMatches.outcome} in ('ambiguous', 'unranked'))::int`,
      agreedNothingFits: sql<number>`count(*) filter (where ${itemMatches.status} = 'no_match' and ${itemMatches.outcome} = 'none')::int`,
      overrodeNothingFits: sql<number>`count(*) filter (where ${itemMatches.status} = 'accepted' and ${itemMatches.outcome} = 'none')::int`,
      pending: sql<number>`count(*) filter (where ${itemMatches.status} = 'suggested')::int`,
    })
    .from(itemMatches)
    .innerJoin(rfqItems, eq(rfqItems.id, itemMatches.rfqItemId))
    .innerJoin(rfqs, eq(rfqs.id, rfqItems.rfqId))
    .where(and(eq(rfqs.organizationId, organizationId), gte(itemMatches.updatedAt, since)));

  const stat = (kind: "extract" | "transcribe" | "clarify") => {
    const s = runStats.find((r) => r.kind === kind);
    return {
      runs: s?.runs ?? 0,
      failed: s?.failed ?? 0,
      retries: s?.retries ?? 0,
      latencyP50Ms: s?.p50 == null ? null : Math.round(s.p50),
      latencyP95Ms: s?.p95 == null ? null : Math.round(s.p95),
      inputTokens: Number(s?.inputTokens ?? 0),
      outputTokens: Number(s?.outputTokens ?? 0) + Number(s?.thinkingTokens ?? 0),
    };
  };
  const extraction = stat("extract");
  const transcription = stat("transcribe");
  const clarification = stat("clarify");
  const matching = {
    runs: match?.runs ?? 0,
    items: match?.items ?? 0,
    degraded: match?.degraded ?? 0,
    latencyP50Ms: match?.p50 == null ? null : Math.round(match.p50),
    latencyP95Ms: match?.p95 == null ? null : Math.round(match.p95),
    inputTokens: Number(match?.inputTokens ?? 0),
    outputTokens: Number(match?.outputTokens ?? 0),
  };
  const totalIn = extraction.inputTokens + transcription.inputTokens + clarification.inputTokens + matching.inputTokens;
  const totalOut = extraction.outputTokens + transcription.outputTokens + clarification.outputTokens + matching.outputTokens;

  return {
    days,
    since: since.toISOString(),
    extraction,
    transcription,
    clarification,
    matching,
    tokens: {
      input: totalIn,
      output: totalOut,
      estimatedCostUsd: prices ? Number(((totalIn * prices.input + totalOut * prices.output) / 1e6).toFixed(6)) : null,
    },
    daily,
    corrections: {
      rfqsReviewed: latestOutput.size,
      rfqsUntouched,
      fieldEdits,
      items: { extracted: itemsExtracted, edited: itemsEdited, removed: itemsRemoved, added: itemsAdded },
    },
    suggestions: {
      decided: decisions?.decided ?? 0,
      acceptedAsSuggested: decisions?.acceptedAsSuggested ?? 0,
      changed: decisions?.changed ?? 0,
      choseFromSeveral: decisions?.choseFromSeveral ?? 0,
      agreedNothingFits: decisions?.agreedNothingFits ?? 0,
      overrodeNothingFits: decisions?.overrodeNothingFits ?? 0,
      pending: decisions?.pending ?? 0,
    },
  };
}
