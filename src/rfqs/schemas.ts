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

export const ListQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().optional().describe("nextCursor from the previous page"),
});

export const RfqStatus = z.enum(["extracting", "extracted", "extraction_failed", "reviewed"]);

export const RfqItem = z.object({
  id: z.uuid(),
  position: z.number().int(),
  description: z.string(),
  productCode: z.string().nullable(),
  quantity: z.number().nullable(),
  unit: z.string().nullable(),
  specs: z.array(z.string()),
  targetPrice: z.number().nullable(),
});

export const ExtractionRun = z.object({
  id: z.uuid(),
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

export const RfqDetail = z.object({
  id: z.uuid(),
  status: RfqStatus,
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
  missingInfo: z.array(z.string()),
  injectionSuspected: z.boolean(),
  confidence: z.number().nullable(),
  items: z.array(RfqItem),
  latestExtraction: ExtractionRun.nullable(),
  sourceText: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const RfqSummary = z.object({
  id: z.uuid(),
  status: RfqStatus,
  customerCompany: z.string().nullable(),
  rfqReference: z.string().nullable(),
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

export type RfqDetailDto = z.infer<typeof RfqDetail>;
export type RfqSummaryDto = z.infer<typeof RfqSummary>;
