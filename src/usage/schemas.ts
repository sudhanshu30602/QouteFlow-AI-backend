import { z } from "zod";

const Step = z.object({
  runs: z.number().int(),
  failed: z.number().int(),
  retries: z.number().int().describe("Extra model calls after invalid output, rate limits or timeouts"),
  latencyP50Ms: z.number().int().nullable(),
  latencyP95Ms: z.number().int().nullable(),
  inputTokens: z.number().int(),
  outputTokens: z.number().int().describe("Including thinking tokens"),
});

export const AiUsageQuery = z.object({ days: z.coerce.number().int().min(1).max(365).default(30) });

export const AiUsage = z.object({
  days: z.number().int(),
  since: z.string(),
  extraction: Step.describe("Text → RFQ fields"),
  transcription: Step.describe("Uploaded document → text"),
  clarification: Step.describe("Open questions → wording for the customer"),
  matching: z.object({
    runs: z.number().int(),
    items: z.number().int(),
    degraded: z.number().int().describe("Runs where the AI was unavailable for some items, which got search results only"),
    latencyP50Ms: z.number().int().nullable(),
    latencyP95Ms: z.number().int().nullable(),
    inputTokens: z.number().int(),
    outputTokens: z.number().int(),
  }),
  tokens: z.object({
    input: z.number().int(),
    output: z.number().int(),
    estimatedCostUsd: z.number().nullable().describe("null unless token prices are configured (free tier costs nothing). Embeddings not included"),
  }),
  daily: z.array(z.object({ day: z.string(), succeeded: z.number().int(), failed: z.number().int() })).describe("Extraction runs per UTC day"),
  corrections: z.object({
    rfqsReviewed: z.number().int().describe("RFQs confirmed in the period"),
    rfqsUntouched: z.number().int().describe("Confirmed exactly as the AI read them"),
    fieldEdits: z.record(z.string(), z.number().int()).describe("How many confirmed RFQs had each field changed by a person"),
    items: z.object({ extracted: z.number().int(), edited: z.number().int(), removed: z.number().int(), added: z.number().int() }),
  }),
  suggestions: z.object({
    decided: z.number().int(),
    acceptedAsSuggested: z.number().int(),
    changed: z.number().int().describe("A single product was suggested and the person chose another, or nothing"),
    choseFromSeveral: z.number().int(),
    agreedNothingFits: z.number().int(),
    overrodeNothingFits: z.number().int().describe("The AI said nothing fits, but the person found a product"),
    pending: z.number().int(),
  }),
});

export type AiUsageDto = z.infer<typeof AiUsage>;
