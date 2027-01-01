import { z } from "zod";

/** API contract for RFQ endpoints. These zod schemas also generate the OpenAPI spec. */

export const MAX_RFQ_TEXT = 50_000;

export const ExtractBody = z.object({
  text: z
    .string()
    .trim()
    .min(1, "RFQ text is empty")
    .max(MAX_RFQ_TEXT, `RFQ text is longer than ${MAX_RFQ_TEXT} characters`)
    .describe("Raw RFQ text: email body, pasted document, chat message"),
});

export const RfqIdParams = z.object({ id: z.uuid() });

export const ExtractDocumentBody = z.object({
  fileName: z.string().trim().min(1, "File name is missing").max(200),
  data: z.base64("The file must be base64-encoded").max(7_100_000, "The file is larger than 5 MB").describe(
    "The file, base64-encoded. PDF, Excel (.xlsx, .xls), PNG, JPEG or WebP up to 5 MB; the type is detected from the content",
  ),
});

export const RfqStatus = z.enum(["extracting", "extracted", "extraction_failed", "reviewed"]);
export const RfqPriority = z.enum(["low", "normal", "high", "urgent"]);
export const RfqOutcome = z.enum(["won", "lost", "cancelled", "closed"]);

export const ListQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().optional().describe("nextCursor from the previous page; keep the same sort and filters"),
  q: z
    .string()
    .trim()
    .max(200)
    .optional()
    .describe("Words that must all appear in the reference, customer, contact, email or items"),
  status: RfqStatus.optional(),
  state: z.enum(["open", "closed", "all"]).default("all").describe("closed: has an outcome"),
  outcome: RfqOutcome.optional(),
  owner: z.union([z.enum(["me", "none"]), z.uuid()]).optional().describe("A member's user id, me, or none (unassigned)"),
  priority: RfqPriority.optional(),
  overdue: z.enum(["true", "false"]).optional().describe("Overdue: open and the due date has passed (UTC)"),
  receivedFrom: z.iso.date().optional().describe("First day, UTC"),
  receivedTo: z.iso.date().optional().describe("Last day, UTC, included"),
  sort: z.enum(["newest", "due"]).default("newest").describe("due: earliest due date first, RFQs without one last"),
});

export const PlanBody = z
  .object({
    ownerId: z.uuid().nullable().optional().describe("null: unassigned"),
    priority: RfqPriority.optional(),
    dueDate: z.iso.date("Due date is not a valid date").nullable().optional(),
  })
  .refine((b) => Object.values(b).some((v) => v !== undefined), "Send at least one field to change");

const itemValues = {
  description: z.string(),
  productCode: z.string().nullable(),
  quantity: z.number().nullable(),
  unit: z.string().nullable(),
  specs: z.array(z.string()),
  targetPrice: z.number().nullable(),
};

const headerValues = {
  customer: z.object({
    company: z.string().nullable(),
    contactName: z.string().nullable(),
    email: z.string().nullable(),
    phone: z.string().nullable(),
  }),
  rfqReference: z.string().nullable(),
  requestedDeliveryDate: z.string().nullable().describe("YYYY-MM-DD"),
  deliveryLocation: z.string().nullable(),
  currency: z.string().nullable(),
  paymentTerms: z.string().nullable(),
  notes: z.string().nullable(),
};

const pipelineValues = {
  owner: z
    .object({ id: z.uuid(), email: z.string().nullable(), active: z.boolean().describe("false: their access was turned off") })
    .nullable(),
  priority: RfqPriority,
  dueDate: z.string().nullable().describe("YYYY-MM-DD: when our quote is due"),
  overdue: z.boolean().describe("Open and the due date has passed (UTC)"),
};

export const RfqItem = z.object({
  id: z.uuid(),
  position: z.number().int(),
  extractedIndex: z
    .number()
    .int()
    .nullable()
    .describe("Index of this item in extracted.items; null if a person added it"),
  ...itemValues,
});

export const ExtractionRun = z.object({
  id: z.uuid(),
  kind: z.enum(["extract", "transcribe"]).describe("transcribe: reading an uploaded document; extract: text → fields"),
  status: z.enum(["succeeded", "failed"]),
  model: z.string(),
  modelVersion: z.string().nullable(),
  promptVersion: z.string(),
  thinking: z.string().nullable(),
  latencyMs: z.number().int().nullable(),
  inputTokens: z.number().int().nullable(),
  outputTokens: z.number().int().nullable(),
  thinkingTokens: z.number().int().nullable(),
  attempts: z.number().int().nullable(),
  error: z.string().nullable(),
  createdAt: z.string(),
});

const Span = z.object({ start: z.number().int(), end: z.number().int() }).nullable().optional();

export const Evidence = z.object({
  header: z.object({
    company: Span, contactName: Span, email: Span, phone: Span, rfqReference: Span, requestedDeliveryDate: Span,
    deliveryLocation: Span, currency: Span, paymentTerms: Span, notes: Span,
  }),
  items: z.array(z.object({ description: Span, productCode: Span, quantity: Span, unit: Span, targetPrice: Span })),
});

export const RfqDetail = z.object({
  id: z.uuid(),
  status: RfqStatus,
  ...pipelineValues,
  outcome: z
    .object({ result: RfqOutcome, reason: z.string().nullable(), closedAt: z.string(), closedBy: z.string().nullable().describe("Email") })
    .nullable()
    .describe("How the RFQ ended; null while it is open"),
  ...headerValues,
  missingInfo: z.array(z.string()).describe("Open questions for the customer"),
  injectionSuspected: z.boolean(),
  confidence: z.number().nullable(),
  items: z.array(RfqItem),
  extracted: z
    .object({ ...headerValues, items: z.array(z.object(itemValues)) })
    .nullable()
    .describe("What the AI read, unchanged by later edits. Compare with the current values to find edits"),
  evidence: Evidence.nullable().describe(
    "Where each value in `extracted` is written in sourceText (UTF-16 offsets; items in the same order). " +
      "null: the AI gave a value that isn't written there this way. Missing: the AI gave no value",
  ),
  reviewedAt: z.string().nullable(),
  linkedCustomer: z
    .object({ id: z.uuid(), name: z.string(), archived: z.boolean() })
    .nullable()
    .describe("The customer record a person linked this RFQ to; customer above is what the RFQ itself says"),
  suggestedCustomers: z
    .array(z.object({ id: z.uuid(), name: z.string(), reason: z.enum(["same_name", "same_email"]) }))
    .describe("Existing customers that look like the one in the RFQ; empty once linked"),
  latestExtraction: ExtractionRun.nullable(),
  sourceText: z.string().describe("Pasted text, or the text read from the uploaded document"),
  source: z.object({
    kind: z.enum(["text", "document"]),
    document: z
      .object({ fileName: z.string(), mimeType: z.string(), sizeBytes: z.number().int() })
      .nullable()
      .describe("The uploaded file; download it from /v1/rfqs/:id/document"),
  }),
  createdAt: z.string(),
  updatedAt: z.string(),
});

/** Blank text is stored as null, so "not stated" has exactly one representation. */
export const text = (label: string, max = 500) =>
  z
    .string()
    .trim()
    .max(max, `${label} is longer than ${max} characters`)
    .transform((s) => s || null)
    .nullable();

export const OutcomeBody = z
  .object({
    outcome: RfqOutcome,
    reason: text("Reason", 2000).default(null).describe("Required unless won"),
  })
  .refine((b) => b.outcome === "won" || b.reason !== null, { path: ["reason"], message: "Give a reason" });

/** Rejects what the numeric column would silently round. */
export const decimal = (label: string, places: number) =>
  z
    .number()
    .max(9_999_999_999, `${label} is too large`)
    .refine((n) => Number(n.toFixed(places)) === n, `${label} can have at most ${places} decimals`);

export const ReviewBody = z.object({
  updatedAt: z.iso.datetime().describe("updatedAt of the version being edited; 409 if it changed since"),
  confirm: z.boolean().describe("true: confirm the values (status reviewed). false: save as a draft"),
  customer: z.object({
    company: text("Company"),
    contactName: text("Contact"),
    email: z
      .union([z.literal("").transform(() => null), z.email("Email address is not valid").max(320)])
      .nullable(),
    phone: text("Phone"),
  }),
  rfqReference: text("Reference"),
  requestedDeliveryDate: z.iso.date("Delivery date is not a valid date").nullable(),
  deliveryLocation: text("Delivery location"),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/, "Currency must be a 3-letter code such as USD")
    .nullable(),
  paymentTerms: text("Payment terms"),
  notes: text("Notes", 10_000),
  missingInfo: z.array(z.string().trim().min(1).max(1000)).max(100).describe("Questions that are still open"),
  items: z
    .array(
      z.object({
        id: z.uuid().optional().describe("Existing item to keep; omit to add one. Items left out are removed"),
        description: z
          .string()
          .trim()
          .min(1, "Every item needs a description")
          .max(2000, "Item description is longer than 2000 characters"),
        productCode: text("Product code"),
        quantity: decimal("Quantity", 3).positive("Quantity must be more than 0").nullable(),
        unit: text("Unit", 50),
        specs: z.array(z.string().trim().min(1).max(500)).max(100),
        targetPrice: decimal("Target price", 4).nonnegative("Target price can't be negative").nullable(),
      }),
    )
    .max(500, "An RFQ can have at most 500 items"),
});

export const RfqSummary = z.object({
  id: z.uuid(),
  status: RfqStatus,
  ...pipelineValues,
  outcome: RfqOutcome.nullable(),
  customerCompany: z.string().nullable(),
  linkedCustomer: z.object({ id: z.uuid(), name: z.string() }).nullable(),
  rfqReference: z.string().nullable(),
  nextFollowUp: z.string().nullable().describe("Due date of the earliest open follow-up, YYYY-MM-DD"),
  itemCount: z.number().int(),
  confidence: z.number().nullable(),
  injectionSuspected: z.boolean(),
  createdAt: z.string(),
});

export const RfqList = z.object({
  items: z.array(RfqSummary),
  nextCursor: z.string().nullable(),
});

export const ErrorResponse = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    rfqId: z.uuid().optional(),
    details: z.unknown().optional(),
  }),
});

export type ReviewInput = z.infer<typeof ReviewBody>;
export type RfqDetailDto = z.infer<typeof RfqDetail>;
export type RfqSummaryDto = z.infer<typeof RfqSummary>;
