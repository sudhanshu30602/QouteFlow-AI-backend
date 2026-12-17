import { and, asc, desc, eq, lt, or, sql } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { extractionRuns, rfqItems, rfqs } from "../db/schema.js";
import { ExtractionError, type ExtractionResult } from "../extraction/extract.js";
import type { RFQ } from "../extraction/schema.js";
import type { RfqDetailDto, RfqSummaryDto } from "./schemas.js";

/** The AI extraction dependency. Injected so tests and evals can swap it. */
export interface Extractor {
  info: { model: string; promptVersion: string; thinking: string | null };
  extract(text: string): Promise<ExtractionResult>;
}

export class NotFoundError extends Error {
  constructor(what: string) {
    super(`${what} not found`);
    this.name = "NotFoundError";
  }
}

/** The RFQ row is kept (status extraction_failed) so nothing the customer sent is lost. */
export class ExtractionFailedError extends Error {
  constructor(
    public readonly rfqId: string,
    message: string,
  ) {
    super(message);
    this.name = "ExtractionFailedError";
  }
}

/**
 * The model's output is schema-valid, but the database is stricter: a date like
 * "2027-02-30" or a currency like "Rs" would fail the insert. Such values become
 * null plus a missingInfo question, so a human resolves them.
 */
export function sanitizeForStorage(data: RFQ): RFQ {
  const missingInfo = [...data.missingInfo];
  let date = data.requestedDeliveryDate;
  if (date !== null) {
    const d = new Date(`${date}T00:00:00Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== date) {
      missingInfo.push(`Confirm requested delivery date (extracted value "${date}" is not a valid date)`);
      date = null;
    }
  }
  let currency = data.currency?.trim().toUpperCase() ?? null;
  if (currency !== null && !/^[A-Z]{3}$/.test(currency)) {
    missingInfo.push(`Confirm currency (extracted value "${data.currency}" is not an ISO 4217 code)`);
    currency = null;
  }
  return { ...data, requestedDeliveryDate: date, currency, missingInfo };
}

export async function extractAndStore(
  db: Db,
  extractor: Extractor,
  organizationId: string,
  text: string,
): Promise<RfqDetailDto> {
  const [created] = await db
    .insert(rfqs)
    .values({ organizationId, sourceText: text, status: "extracting" })
    .returning({ id: rfqs.id });
  const rfqId = created!.id;

  let result: ExtractionResult;
  try {
    result = await extractor.extract(text);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await db.transaction(async (tx) => {
      await tx.update(rfqs).set({ status: "extraction_failed" }).where(eq(rfqs.id, rfqId));
      await tx.insert(extractionRuns).values({
        rfqId,
        status: "failed",
        model: extractor.info.model,
        promptVersion: extractor.info.promptVersion,
        thinking: extractor.info.thinking,
        error: message,
        output: err instanceof ExtractionError && err.rawOutput ? { raw: err.rawOutput } : null,
      });
    });
    throw new ExtractionFailedError(rfqId, message);
  }

  const { meta } = result;
  const data = sanitizeForStorage(result.data);
  await db.transaction(async (tx) => {
    await tx
      .update(rfqs)
      .set({
        status: "extracted",
        customerCompany: data.customer.company,
        customerContactName: data.customer.contactName,
        customerEmail: data.customer.email,
        customerPhone: data.customer.phone,
        rfqReference: data.rfqReference,
        requestedDeliveryDate: data.requestedDeliveryDate,
        deliveryLocation: data.deliveryLocation,
        currency: data.currency,
        paymentTerms: data.paymentTerms,
        notes: data.notes,
        missingInfo: data.missingInfo,
        injectionSuspected: data.injectionSuspected,
        confidence: Math.round(data.confidence * 100) / 100,
      })
      .where(eq(rfqs.id, rfqId));
    if (data.lineItems.length) {
      await tx.insert(rfqItems).values(
        data.lineItems.map((item, position) => ({
          rfqId,
          position,
          extractedIndex: position,
          description: item.description,
          productCode: item.productCode,
          quantity: item.quantity,
          unit: item.unit,
          specs: item.specs,
          targetPrice: item.targetPrice,
        })),
      );
    }
    await tx.insert(extractionRuns).values({
      rfqId,
      status: "succeeded",
      model: meta.model,
      modelVersion: meta.modelVersion,
      promptVersion: meta.promptVersion,
      thinking: meta.thinking,
      latencyMs: meta.latencyMs,
      inputTokens: meta.inputTokens,
      outputTokens: meta.outputTokens,
      thinkingTokens: meta.thinkingTokens,
      attempts: meta.attempts,
      output: result.data, // unsanitized model output, for audit and evals
    });
  });

  return getRfq(db, organizationId, rfqId);
}

/**
 * Well above the extractor's total time budget, so an extraction that is still
 * running (here or on another instance) is never marked as failed.
 */
export const STALE_EXTRACTION_MS = 5 * 60_000;

/**
 * RFQs stay "extracting" forever if the server dies mid-extraction. Marks old
 * ones extraction_failed, with a failed run for the audit trail. Returns their ids.
 */
export async function failStaleExtractions(
  db: Db,
  info: Extractor["info"],
  staleMs = STALE_EXTRACTION_MS,
): Promise<string[]> {
  return db.transaction(async (tx) => {
    const stale = await tx
      .update(rfqs)
      .set({ status: "extraction_failed" })
      .where(
        and(
          eq(rfqs.status, "extracting"),
          sql`${rfqs.createdAt} < now() - make_interval(secs => ${staleMs / 1000})`,
        ),
      )
      .returning({ id: rfqs.id });
    if (stale.length) {
      await tx.insert(extractionRuns).values(
        stale.map(({ id }) => ({
          rfqId: id,
          status: "failed" as const,
          model: info.model,
          promptVersion: info.promptVersion,
          thinking: info.thinking,
          error: "Extraction was interrupted and never finished",
        })),
      );
    }
    return stale.map((r) => r.id);
  });
}

/** The AI's values as they were first stored, so an untouched field never looks edited. */
function extractedValues(output: RFQ): NonNullable<RfqDetailDto["extracted"]> {
  const data = sanitizeForStorage(output);
  const round = (n: number | null, places: number) => (n === null ? null : Number(n.toFixed(places)));
  return {
    customer: data.customer,
    rfqReference: data.rfqReference,
    requestedDeliveryDate: data.requestedDeliveryDate,
    deliveryLocation: data.deliveryLocation,
    currency: data.currency,
    paymentTerms: data.paymentTerms,
    notes: data.notes,
    items: data.lineItems.map((i) => ({
      ...i,
      quantity: round(i.quantity, 3),
      targetPrice: round(i.targetPrice, 4),
    })),
  };
}

export async function getRfq(db: Db, organizationId: string, id: string): Promise<RfqDetailDto> {
  const [rfq] = await db
    .select()
    .from(rfqs)
    .where(and(eq(rfqs.id, id), eq(rfqs.organizationId, organizationId)));
  if (!rfq) throw new NotFoundError("RFQ");

  const items = await db
    .select()
    .from(rfqItems)
    .where(eq(rfqItems.rfqId, id))
    .orderBy(asc(rfqItems.position));
  const [run] = await db
    .select()
    .from(extractionRuns)
    .where(eq(extractionRuns.rfqId, id))
    .orderBy(desc(extractionRuns.createdAt))
    .limit(1);
  const [succeeded] = await db
    .select({ output: extractionRuns.output })
    .from(extractionRuns)
    .where(and(eq(extractionRuns.rfqId, id), eq(extractionRuns.status, "succeeded")))
    .orderBy(desc(extractionRuns.createdAt))
    .limit(1);

  return {
    id: rfq.id,
    status: rfq.status,
    customer: {
      company: rfq.customerCompany,
      contactName: rfq.customerContactName,
      email: rfq.customerEmail,
      phone: rfq.customerPhone,
    },
    rfqReference: rfq.rfqReference,
    requestedDeliveryDate: rfq.requestedDeliveryDate,
    deliveryLocation: rfq.deliveryLocation,
    currency: rfq.currency,
    paymentTerms: rfq.paymentTerms,
    notes: rfq.notes,
    missingInfo: rfq.missingInfo,
    injectionSuspected: rfq.injectionSuspected,
    confidence: rfq.confidence,
    items: items.map((i) => ({
      id: i.id,
      position: i.position,
      extractedIndex: i.extractedIndex,
      description: i.description,
      productCode: i.productCode,
      quantity: i.quantity,
      unit: i.unit,
      specs: i.specs,
      targetPrice: i.targetPrice,
    })),
    extracted: succeeded ? extractedValues(succeeded.output as RFQ) : null,
    reviewedAt: rfq.reviewedAt?.toISOString() ?? null,
    latestExtraction: run
      ? {
          id: run.id,
          status: run.status,
          model: run.model,
          modelVersion: run.modelVersion,
          promptVersion: run.promptVersion,
          thinking: run.thinking,
          latencyMs: run.latencyMs,
          inputTokens: run.inputTokens,
          outputTokens: run.outputTokens,
          thinkingTokens: run.thinkingTokens,
          attempts: run.attempts,
          error: run.error,
          createdAt: run.createdAt.toISOString(),
        }
      : null,
    sourceText: rfq.sourceText,
    createdAt: rfq.createdAt.toISOString(),
    updatedAt: rfq.updatedAt.toISOString(),
  };
}

/** Cursor = base64url("<createdAt ISO>|<id>"): stable keyset pagination, newest first. */
const encodeCursor = (createdAt: Date, id: string) =>
  Buffer.from(`${createdAt.toISOString()}|${id}`).toString("base64url");

function decodeCursor(cursor: string): { createdAt: Date; id: string } | null {
  const [iso, id] = Buffer.from(cursor, "base64url").toString().split("|");
  const createdAt = new Date(iso ?? "");
  if (!id || isNaN(createdAt.getTime())) return null;
  return { createdAt, id };
}

export class InvalidCursorError extends Error {}

export async function listRfqs(
  db: Db,
  organizationId: string,
  opts: { limit: number; cursor?: string },
): Promise<{ items: RfqSummaryDto[]; nextCursor: string | null }> {
  let after;
  if (opts.cursor) {
    const c = decodeCursor(opts.cursor);
    if (!c) throw new InvalidCursorError("Invalid cursor");
    after = or(
      lt(rfqs.createdAt, c.createdAt),
      and(eq(rfqs.createdAt, c.createdAt), lt(rfqs.id, c.id)),
    );
  }

  const rows = await db
    .select({
      id: rfqs.id,
      status: rfqs.status,
      customerCompany: rfqs.customerCompany,
      rfqReference: rfqs.rfqReference,
      confidence: rfqs.confidence,
      injectionSuspected: rfqs.injectionSuspected,
      createdAt: rfqs.createdAt,
      // Table-qualified on purpose: inside a subquery Drizzle renders ${rfqs.id}
      // as bare "id", which would resolve to rfq_items.id and always count 0.
      itemCount: sql<number>`(select count(*) from "rfq_items" ri where ri."rfq_id" = "rfqs"."id")::int`,
    })
    .from(rfqs)
    .where(and(eq(rfqs.organizationId, organizationId), after))
    .orderBy(desc(rfqs.createdAt), desc(rfqs.id))
    .limit(opts.limit + 1);

  const page = rows.slice(0, opts.limit);
  const last = page.at(-1);
  return {
    items: page.map((r) => ({ ...r, itemCount: Number(r.itemCount), createdAt: r.createdAt.toISOString() })),
    nextCursor: rows.length > opts.limit && last ? encodeCursor(last.createdAt, last.id) : null,
  };
}
