import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { Db } from "../db/client.js";
import {
  ErrorResponse,
  ExtractBody,
  ListQuery,
  ReviewBody,
  RfqDetail,
  RfqIdParams,
  RfqList,
} from "../rfqs/schemas.js";
import { saveReview } from "../rfqs/review.js";
import { extractAndStore, getRfq, listRfqs, type Extractor } from "../rfqs/service.js";

export interface RfqRoutesOptions {
  db: Db;
  extractor: Extractor;
}

export const rfqRoutes: FastifyPluginAsyncZod<RfqRoutesOptions> = async (app, { db, extractor }) => {
  app.post(
    "/v1/rfqs/extract",
    {
      schema: {
        tags: ["RFQs"],
        summary: "Create an RFQ from raw text and extract its fields with AI",
        description:
          "Stores the RFQ, runs AI extraction and returns the structured result for human review. " +
          "If extraction fails the RFQ is still stored with status extraction_failed (502 includes its id).",
        body: ExtractBody,
        response: { 201: RfqDetail, 401: ErrorResponse, 403: ErrorResponse, 400: ErrorResponse, 502: ErrorResponse },
      },
    },
    async (req, reply) => {
      const rfq = await extractAndStore(db, extractor, req.organizationId, req.body.text);
      return reply.code(201).send(rfq);
    },
  );

  app.get(
    "/v1/rfqs",
    {
      schema: {
        tags: ["RFQs"],
        summary: "List RFQs, newest first",
        querystring: ListQuery,
        response: { 200: RfqList, 401: ErrorResponse, 403: ErrorResponse, 400: ErrorResponse },
      },
    },
    async (req) => listRfqs(db, req.organizationId, req.query),
  );

  app.get(
    "/v1/rfqs/:id",
    {
      schema: {
        tags: ["RFQs"],
        summary: "Get one RFQ with line items and the latest extraction run",
        params: RfqIdParams,
        response: { 200: RfqDetail, 401: ErrorResponse, 403: ErrorResponse, 400: ErrorResponse, 404: ErrorResponse },
      },
    },
    async (req) => getRfq(db, req.organizationId, req.params.id),
  );

  app.put(
    "/v1/rfqs/:id/review",
    {
      schema: {
        tags: ["RFQs"],
        summary: "Correct an RFQ's fields, and optionally confirm them",
        description:
          "Replaces all reviewable fields and items. Confirming needs a company and at least one item, each with " +
          "a quantity and unit (422 lists what is missing). Saving a reviewed RFQ as a draft reopens it. " +
          "The AI's original output is never changed.",
        params: RfqIdParams,
        body: ReviewBody,
        response: {
          200: RfqDetail,
          400: ErrorResponse,
          401: ErrorResponse,
          403: ErrorResponse,
          404: ErrorResponse,
          409: ErrorResponse,
          422: ErrorResponse,
        },
      },
    },
    async (req) => saveReview(db, req.organizationId, req.user.id, req.params.id, req.body),
  );
};
