import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { Db } from "../db/client.js";
import { ErrorResponse } from "../rfqs/schemas.js";
import { AiUsage, AiUsageQuery } from "../usage/schemas.js";
import { getAiUsage, type TokenPrices } from "../usage/service.js";

export const usageRoutes: FastifyPluginAsyncZod<{ db: Db; prices: TokenPrices | null }> = async (app, { db, prices }) => {
  app.get(
    "/v1/ai-usage",
    {
      schema: {
        tags: ["AI usage"],
        summary: "AI volume, failures, latency, tokens and correction rates",
        description: "For the caller's organization over the last `days` days (default 30).",
        querystring: AiUsageQuery,
        response: { 200: AiUsage, 400: ErrorResponse, 401: ErrorResponse, 403: ErrorResponse },
      },
    },
    async (req) => getAiUsage(db, req.organizationId, req.query.days, prices),
  );
};
