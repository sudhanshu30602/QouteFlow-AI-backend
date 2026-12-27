import { requirePermission } from "../auth/hooks.js";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { Db } from "../db/client.js";
import { MatchDecision, MatchParams, RfqMatches } from "../matching/schemas.js";
import { decideMatch, getMatches, runMatching } from "../matching/service.js";
import type { Matcher } from "../matching/suggest.js";
import { requireOpenRfq } from "../rfqs/pipeline.js";
import { ErrorResponse, RfqIdParams } from "../rfqs/schemas.js";

const errors = { 400: ErrorResponse, 401: ErrorResponse, 403: ErrorResponse, 404: ErrorResponse };

export const matchRoutes: FastifyPluginAsyncZod<{ db: Db; matcher: Matcher }> = async (app, { db, matcher }) => {
  app.get(
    "/v1/rfqs/:id/matches",
    {
      schema: {
        tags: ["Matching"],
        summary: "Get the product match of every RFQ item",
        params: RfqIdParams,
        response: { 200: RfqMatches, ...errors },
      },
    },
    async (req) => getMatches(db, req.organizationId, req.params.id),
  );

  app.post(
    "/v1/rfqs/:id/matches",
    {
      preHandler: [requirePermission("matchProducts"), requireOpenRfq(db, "rfq")],
      schema: {
        tags: ["Matching"],
        summary: "Suggest products for all undecided items",
        description:
          "Exact SKUs first, then search plus AI comparison. Suggestions are never final: a person accepts them. " +
          "If the AI is unavailable, items get plain search results instead of an error.",
        params: RfqIdParams,
        response: { 200: RfqMatches, ...errors, 409: ErrorResponse, 422: ErrorResponse },
      },
    },
    async (req) => runMatching(db, matcher, req.organizationId, req.user.id, req.params.id),
  );

  app.put(
    "/v1/rfqs/:id/matches/:itemId",
    {
      preHandler: [requirePermission("matchProducts"), requireOpenRfq(db, "rfq")],
      schema: {
        tags: ["Matching"],
        summary: "Choose the product for an item, or decide that none fits",
        params: MatchParams,
        body: MatchDecision,
        response: { 200: RfqMatches, ...errors, 409: ErrorResponse, 422: ErrorResponse },
      },
    },
    async (req) =>
      decideMatch(db, req.organizationId, req.user.id, req.params.id, req.params.itemId, req.body.productId),
  );
};
