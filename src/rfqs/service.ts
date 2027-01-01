import { createHash } from "node:crypto";
import { and, asc, desc, eq, inArray, isNotNull, isNull, or, sql, type SQL } from "drizzle-orm";
import type { z } from "zod";
import { record } from "../audit/record.js";
import type { Db } from "../db/client.js";
import { customers, extractionRuns, memberships, rfqDocuments, rfqItems, rfqs } from "../db/schema.js";
import { customerNameKey } from "../customers/text.js";
import { ExtractionError, type ExtractionResult } from "../extraction/extract.js";
import { MAX_DOCUMENT_BYTES, sniffMime, type DocumentMime, type TranscriptionResult } from "../extraction/transcribe.js";
import { sniffSpreadsheet, SpreadsheetError, spreadsheetToText, type SpreadsheetMime } from "../extraction/spreadsheet.js";
import { locateEvidence } from "../extraction/evidence.js";
import type { RFQ } from "../extraction/schema.js";
import { MAX_RFQ_TEXT, type ListQuery, type RfqDetailDto, type RfqSummaryDto } from "./schemas.js";

/** The AI extraction dependency. Injected so tests and evals can swap it. */
export interface Extractor {
  info: { model: string; promptVersion: string; thinking: string | null };
  extract(text: string): Promise<ExtractionResult>;
  /** Document → text, the step before extract() for uploaded files. */
  transcribe(bytes: Uint8Array, mimeType: DocumentMime): Promise<TranscriptionResult>;
}

/** An upload that can't be processed at all: nothing is stored. */
export class DocumentRejectedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DocumentRejectedError";
  }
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
    /** Safe to show the user; otherwise a generic message is shown. */
    public readonly publicMessage?: string,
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

const onRfq = (organizationId: string, actorId: string | null, rfqId: string) => ({
  organizationId, actorId, entity: "rfq" as const, entityId: rfqId, rfqId,
});

export async function extractAndStore(
  db: Db,
  extractor: Extractor,
  organizationId: string,
  userId: string,
  text: string,
): Promise<RfqDetailDto> {
  const rfqId = await db.transaction(async (tx) => {
    const [created] = await tx
      .insert(rfqs)
      .values({ organizationId, sourceText: text, status: "extracting" })
      .returning({ id: rfqs.id });
    await record(tx, { ...onRfq(organizationId, userId, created!.id), action: "rfq.created", details: { source: "text" } });
    return created!.id;
  });
  await runExtraction(db, extractor, organizationId, rfqId, text);
  return getRfq(db, organizationId, rfqId);
}

/**
 * Creates an RFQ from a PDF, image or Excel file: stores the file, gets its text, then extracts from that.
 * PDFs and images are transcribed by AI; if that fails the RFQ is kept as extraction_failed with the file
 * attached. Excel files are read by code first, so one that can't be read is refused and nothing is stored.
 */
export async function extractDocumentAndStore(
  db: Db,
  extractor: Extractor,
  organizationId: string,
  userId: string,
  file: { fileName: string; bytes: Uint8Array },
): Promise<RfqDetailDto> {
  if (file.bytes.length > MAX_DOCUMENT_BYTES) {
    throw new DocumentRejectedError(`The file is larger than ${MAX_DOCUMENT_BYTES / 1024 / 1024} MB`);
  }
  const scanType = sniffMime(file.bytes);
  const sheetType = scanType ? null : sniffSpreadsheet(file.bytes);
  const mimeType = scanType ?? sheetType;
  if (!mimeType) throw new DocumentRejectedError("Upload a PDF, Excel (.xlsx or .xls), PNG, JPEG or WebP file");
  const sheetText = sheetType && readSpreadsheet(file.bytes, sheetType);

  const rfqId = await db.transaction(async (tx) => {
    const [created] = await tx
      .insert(rfqs)
      .values({ organizationId, sourceText: sheetText ?? "", sourceKind: "document", status: "extracting" })
      .returning({ id: rfqs.id });
    await tx.insert(rfqDocuments).values({
      rfqId: created!.id,
      fileName: file.fileName,
      mimeType,
      sizeBytes: file.bytes.length,
      sha256: createHash("sha256").update(file.bytes).digest("hex"),
      data: Buffer.from(file.bytes),
    });
    await record(tx, { ...onRfq(organizationId, userId, created!.id), action: "rfq.created", details: { source: "document" } });
    return created!.id;
  });

  if (sheetText !== null) {
    await runExtraction(db, extractor, organizationId, rfqId, sheetText);
    return getRfq(db, organizationId, rfqId);
  }

  const fail = async (message: string, meta?: TranscriptionResult["meta"], publicMessage?: string) => {
    await db.transaction(async (tx) => {
      await tx.update(rfqs).set({ status: "extraction_failed" }).where(eq(rfqs.id, rfqId));
      await tx.insert(extractionRuns).values({
        rfqId,
        kind: "transcribe",
        status: "failed",
        model: meta?.model ?? extractor.info.model,
        modelVersion: meta?.modelVersion,
        promptVersion: meta?.promptVersion ?? "t1",
        latencyMs: meta?.latencyMs,
        inputTokens: meta?.inputTokens,
        outputTokens: meta?.outputTokens,
        thinkingTokens: meta?.thinkingTokens,
        attempts: meta?.attempts,
        error: message,
      });
      await record(tx, { ...onRfq(organizationId, null, rfqId), action: "rfq.extraction_failed" });
    });
    throw new ExtractionFailedError(rfqId, message, publicMessage);
  };

  let transcription: TranscriptionResult;
  try {
    transcription = await extractor.transcribe(file.bytes, scanType!);
  } catch (err) {
    return fail(err instanceof Error ? err.message : String(err));
  }
  const { meta } = transcription;
  if (!transcription.readable) {
    const why = `The document can't be read: ${transcription.problem}`;
    return fail(why, meta, `${why}. Try a sharper scan, or paste the text instead.`);
  }

  await db.transaction(async (tx) => {
    await tx.update(rfqs).set({ sourceText: transcription.text }).where(eq(rfqs.id, rfqId));
    await tx.insert(extractionRuns).values({
      rfqId,
      kind: "transcribe",
      status: "succeeded",
      model: meta.model,
      modelVersion: meta.modelVersion,
      promptVersion: meta.promptVersion,
      latencyMs: meta.latencyMs,
      inputTokens: meta.inputTokens,
      outputTokens: meta.outputTokens,
      thinkingTokens: meta.thinkingTokens,
      attempts: meta.attempts,
      output: { characters: transcription.text.length },
    });
  });
  await runExtraction(db, extractor, organizationId, rfqId, transcription.text);
  return getRfq(db, organizationId, rfqId);
}

function readSpreadsheet(bytes: Uint8Array, type: SpreadsheetMime): string {
  try {
    const text = spreadsheetToText(bytes, type);
    if (text.length > MAX_RFQ_TEXT) {
      throw new SpreadsheetError("This Excel file has too much text for one RFQ. Keep only the items to quote and retry");
    }
    return text;
  } catch (err) {
    throw err instanceof SpreadsheetError ? new DocumentRejectedError(err.message) : err;
  }
}

export async function getRfqDocument(db: Db, organizationId: string, rfqId: string) {
  const [row] = await db
    .select({ fileName: rfqDocuments.fileName, mimeType: rfqDocuments.mimeType, data: rfqDocuments.data })
    .from(rfqDocuments)
    .innerJoin(rfqs, eq(rfqs.id, rfqDocuments.rfqId))
    .where(and(eq(rfqDocuments.rfqId, rfqId), eq(rfqs.organizationId, organizationId)));
  if (!row) throw new NotFoundError("Document");
  return row;
}

/** From about here (300 items) an extraction can run out of time. */
const LONG_TEXT = 18_000;

/** Runs text extraction for an RFQ in status "extracting" and stores the result or the failure. */
async function runExtraction(db: Db, extractor: Extractor, organizationId: string, rfqId: string, text: string): Promise<void> {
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
      await record(tx, { ...onRfq(organizationId, null, rfqId), action: "rfq.extraction_failed" });
    });
    throw new ExtractionFailedError(
      rfqId,
      message,
      text.length > LONG_TEXT ? "The AI couldn't read this long RFQ in time. Split it into parts of up to 300 items and add each one" : undefined,
    );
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
    await record(tx, { ...onRfq(organizationId, null, rfqId), action: "rfq.extracted", details: { items: data.lineItems.length } });
  });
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
      .returning({ id: rfqs.id, organizationId: rfqs.organizationId });
    if (stale.length) {
      await record(tx, ...stale.map((r) => ({ ...onRfq(r.organizationId, null, r.id), action: "rfq.extraction_failed" as const })));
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

/** Open and past its due date. Dates are compared in UTC, like quote validity. */
export const isOverdue = sql<boolean>`(${rfqs.outcome} is null and coalesce(${rfqs.dueDate} < (now() at time zone 'UTC')::date, false))`;

const ownerDto = (id: string | null, email: string | null | undefined, deactivatedAt: Date | null | undefined) =>
  id ? { id, email: email ?? null, active: !deactivatedAt } : null;

export async function getRfq(db: Db, organizationId: string, id: string): Promise<RfqDetailDto> {
  const [row] = await db
    .select({ rfq: rfqs, overdue: isOverdue })
    .from(rfqs)
    .where(and(eq(rfqs.id, id), eq(rfqs.organizationId, organizationId)));
  if (!row) throw new NotFoundError("RFQ");
  const { rfq, overdue } = row;

  const peopleIds = [rfq.ownerId, rfq.closedBy].filter((p) => p !== null);
  const people = peopleIds.length
    ? await db
        .select({ id: memberships.userId, email: memberships.email, deactivatedAt: memberships.deactivatedAt })
        .from(memberships)
        .where(and(eq(memberships.organizationId, organizationId), inArray(memberships.userId, peopleIds)))
    : [];
  const owner = people.find((p) => p.id === rfq.ownerId);

  const items = await db
    .select()
    .from(rfqItems)
    .where(eq(rfqItems.rfqId, id))
    .orderBy(asc(rfqItems.position));
  const [run] = await db
    .select()
    .from(extractionRuns)
    .where(and(eq(extractionRuns.rfqId, id), inArray(extractionRuns.kind, ["extract", "transcribe"])))
    .orderBy(desc(extractionRuns.createdAt))
    .limit(1);
  const [succeeded] = await db
    .select({ output: extractionRuns.output })
    .from(extractionRuns)
    .where(and(eq(extractionRuns.rfqId, id), eq(extractionRuns.status, "succeeded"), eq(extractionRuns.kind, "extract")))
    .orderBy(desc(extractionRuns.createdAt))
    .limit(1);
  const [document] = await db
    .select({ fileName: rfqDocuments.fileName, mimeType: rfqDocuments.mimeType, sizeBytes: rfqDocuments.sizeBytes })
    .from(rfqDocuments)
    .where(eq(rfqDocuments.rfqId, id));

  const [linked] = rfq.customerId
    ? await db
        .select({ id: customers.id, name: customers.name, archivedAt: customers.archivedAt })
        .from(customers)
        .where(eq(customers.id, rfq.customerId))
    : [];

  return {
    id: rfq.id,
    status: rfq.status,
    owner: ownerDto(rfq.ownerId, owner?.email, owner?.deactivatedAt),
    priority: rfq.priority,
    dueDate: rfq.dueDate,
    overdue,
    outcome: rfq.outcome
      ? {
          result: rfq.outcome,
          reason: rfq.outcomeReason,
          closedAt: rfq.closedAt!.toISOString(),
          closedBy: people.find((p) => p.id === rfq.closedBy)?.email ?? null,
        }
      : null,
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
    evidence: succeeded ? locateEvidence(rfq.sourceText, sanitizeForStorage(succeeded.output as RFQ)) : null,
    reviewedAt: rfq.reviewedAt?.toISOString() ?? null,
    linkedCustomer: linked ? { id: linked.id, name: linked.name, archived: linked.archivedAt !== null } : null,
    suggestedCustomers: linked ? [] : await suggestCustomers(db, organizationId, rfq.customerCompany, rfq.customerEmail),
    latestExtraction: run
      ? {
          id: run.id,
          kind: run.kind as "extract" | "transcribe",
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
    source: {
      kind: rfq.sourceKind,
      document: document ?? null,
    },
    createdAt: rfq.createdAt.toISOString(),
    updatedAt: rfq.updatedAt.toISOString(),
  };
}

/**
 * Existing customers that look like the one written in an RFQ: same normalised name (the
 * duplicate rule) or same email. Only suggestions: a person links the RFQ. Archived ones are left out.
 */
async function suggestCustomers(db: Db, organizationId: string, company: string | null, email: string | null) {
  const nameKey = company ? customerNameKey(company) : "";
  const mail = email?.trim().toLowerCase() || "";
  if (!nameKey && !mail) return [];
  const rows = await db
    .select({ id: customers.id, name: customers.name, nameKey: customers.nameKey })
    .from(customers)
    .where(
      and(
        eq(customers.organizationId, organizationId),
        isNull(customers.archivedAt),
        or(nameKey ? eq(customers.nameKey, nameKey) : undefined, mail ? eq(customers.email, mail) : undefined),
      ),
    )
    .orderBy(asc(customers.nameKey))
    .limit(5);
  return rows.map((r) => ({ id: r.id, name: r.name, reason: r.nameKey === nameKey ? ("same_name" as const) : ("same_email" as const) }));
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/** Microseconds, as Postgres stores them: a JS Date would drop digits and skip rows at a page break. */
const createdAtText = sql<string>`to_char(${rfqs.createdAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
/** RFQs without a due date sort last. */
const dueKey = sql<string>`coalesce(${rfqs.dueDate}, 'infinity'::date)`;

/** Cursor = base64url("<createdAt>|<id>"), plus "|<due date>" when sorted by due date: stable keyset pagination. */
const encodeCursor = (...parts: string[]) => Buffer.from(parts.join("|")).toString("base64url");

export class InvalidCursorError extends Error {}

/** False for dates like 2027-02-30, which JS rolls over and Postgres rejects. */
const isRealDate = (s: string) => {
  const d = new Date(s);
  return !isNaN(d.getTime()) && d.toISOString().startsWith(s.replace("Z", ""));
};

function afterCursor(cursor: string, sort: ListOptions["sort"]): SQL {
  const parts = Buffer.from(cursor, "base64url").toString().split("|");
  const [createdAt = "", id = "", due = ""] = parts;
  const valid =
    parts.length === (sort === "due" ? 3 : 2) &&
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/.test(createdAt) &&
    isRealDate(createdAt.slice(0, 19) + "Z") &&
    UUID.test(id) &&
    (sort !== "due" || due === "infinity" || (/^\d{4}-\d\d-\d\d$/.test(due) && isRealDate(due)));
  if (!valid) throw new InvalidCursorError("Invalid cursor");
  const older = sql`(${rfqs.createdAt}, ${rfqs.id}) < (${createdAt}::timestamptz, ${id}::uuid)`;
  return sort === "due" ? sql`(${dueKey} > ${due}::date or (${dueKey} = ${due}::date and ${older}))` : older;
}

type ListOptions = z.infer<typeof ListQuery>;

export async function listRfqs(
  db: Db,
  organizationId: string,
  userId: string,
  opts: ListOptions,
): Promise<{ items: RfqSummaryDto[]; nextCursor: string | null }> {
  const words = opts.q ? opts.q.toLowerCase().split(/\s+/).filter(Boolean) : [];
  const haystack = sql`lower(concat_ws(' ', ${rfqs.rfqReference}, ${rfqs.customerCompany}, ${rfqs.customerContactName}, ${rfqs.customerEmail}, ${customers.name}))`;
  const matches = (word: string) => sql`(strpos(${haystack}, ${word}) > 0 or exists (
    select 1 from "rfq_items" ri where ri."rfq_id" = "rfqs"."id"
    and strpos(lower(concat_ws(' ', ri."product_code", ri."description")), ${word}) > 0))`;

  const rows = await db
    .select({
      id: rfqs.id,
      status: rfqs.status,
      outcome: rfqs.outcome,
      priority: rfqs.priority,
      dueDate: rfqs.dueDate,
      overdue: isOverdue,
      ownerId: rfqs.ownerId,
      ownerEmail: memberships.email,
      ownerDeactivatedAt: memberships.deactivatedAt,
      customerCompany: rfqs.customerCompany,
      linkedId: customers.id,
      linkedName: customers.name,
      rfqReference: rfqs.rfqReference,
      confidence: rfqs.confidence,
      injectionSuspected: rfqs.injectionSuspected,
      createdAt: rfqs.createdAt,
      cursorCreatedAt: createdAtText,
      nextFollowUp: sql<string | null>`(select min(f."due_date")::text from "follow_ups" f where f."rfq_id" = "rfqs"."id" and f."status" = 'open')`,
      // Table-qualified on purpose: inside a subquery Drizzle renders ${rfqs.id}
      // as bare "id", which would resolve to rfq_items.id and always count 0.
      itemCount: sql<number>`(select count(*) from "rfq_items" ri where ri."rfq_id" = "rfqs"."id")::int`,
    })
    .from(rfqs)
    .leftJoin(customers, eq(customers.id, rfqs.customerId))
    .leftJoin(memberships, eq(memberships.userId, rfqs.ownerId))
    .where(
      and(
        eq(rfqs.organizationId, organizationId),
        opts.cursor === undefined ? undefined : afterCursor(opts.cursor, opts.sort),
        opts.status && eq(rfqs.status, opts.status),
        opts.state === "open" ? isNull(rfqs.outcome) : opts.state === "closed" ? isNotNull(rfqs.outcome) : undefined,
        opts.outcome && eq(rfqs.outcome, opts.outcome),
        opts.owner === undefined
          ? undefined
          : opts.owner === "none"
            ? isNull(rfqs.ownerId)
            : eq(rfqs.ownerId, opts.owner === "me" ? userId : opts.owner),
        opts.priority && eq(rfqs.priority, opts.priority),
        opts.overdue && (opts.overdue === "true" ? isOverdue : sql`not ${isOverdue}`),
        opts.receivedFrom ? sql`${rfqs.createdAt} >= ${opts.receivedFrom}::date::timestamp at time zone 'UTC'` : undefined,
        opts.receivedTo ? sql`${rfqs.createdAt} < (${opts.receivedTo}::date + 1)::timestamp at time zone 'UTC'` : undefined,
        ...words.map(matches),
      ),
    )
    .orderBy(...(opts.sort === "due" ? [asc(dueKey)] : []), desc(rfqs.createdAt), desc(rfqs.id))
    .limit(opts.limit + 1);

  const page = rows.slice(0, opts.limit);
  const last = rows.length > opts.limit ? page.at(-1) : undefined;
  return {
    items: page.map(({ linkedId, linkedName, ownerId, ownerEmail, ownerDeactivatedAt, ...r }) => ({
      ...r,
      owner: ownerDto(ownerId, ownerEmail, ownerDeactivatedAt),
      linkedCustomer: linkedId ? { id: linkedId, name: linkedName! } : null,
      itemCount: Number(r.itemCount),
      createdAt: r.createdAt.toISOString(),
    })),
    nextCursor: last
      ? encodeCursor(last.cursorCreatedAt, last.id, ...(opts.sort === "due" ? [last.dueDate ?? "infinity"] : []))
      : null,
  };
}
