import { z } from "zod";
import { Product } from "../products/schemas.js";

export const ItemMatch = z.object({
  itemId: z.uuid(),
  status: z
    .enum(["unmatched", "suggested", "accepted", "no_match"])
    .describe("unmatched: matching hasn't run. suggested: waiting for a person. accepted / no_match: a person decided"),
  product: Product.nullable().describe("accepted: the chosen product. suggested: the proposal, if one product fits"),
  outcome: z
    .enum(["match", "ambiguous", "none", "unranked"])
    .nullable()
    .describe("match: one fits. ambiguous: several fit. none: nothing fits. unranked: AI unavailable, search results only"),
  source: z.enum(["exact_sku", "ai", "search"]).nullable(),
  confidence: z.enum(["high", "medium", "low"]).nullable(),
  reason: z.string().nullable(),
  candidates: z.array(Product).describe("Best first; inactive products are left out"),
});

export const RfqMatches = z.object({
  items: z.array(ItemMatch).describe("One per RFQ item, in order"),
  aiUnavailable: z.boolean().describe("True if AI wasn't fully available in the last run, so suggestions may be missing"),
  productsNotIndexed: z
    .number()
    .int()
    .describe("Active products without an embedding yet. Search finds them by words only, not by meaning"),
});

export const MatchParams = z.object({ id: z.uuid(), itemId: z.uuid() });
export const MatchDecision = z.object({
  productId: z.uuid().nullable().describe("The product to use, or null if nothing in the catalogue fits"),
});

export type ItemMatchDto = z.infer<typeof ItemMatch>;
export type RfqMatchesDto = z.infer<typeof RfqMatches>;
