import { requirePermission } from "../auth/hooks.js";
import type { FastifyRequest } from "fastify";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { Db } from "../db/client.js";
import {
  ErrorResponse,
  ExtractBody,
  ExtractDocumentBody,
  ListQuery,
  OutcomeBody,
  PlanBody,
  ReviewBody,
  RfqDetail,
  RfqIdParams,
  RfqList,
} from "../rfqs/schemas.js";
import { closeRfq, planRfq, reopenRfq, requireOpenRfq } from "../rfqs/pipeline.js";
import { saveReview } from "../rfqs/review.js";
import {
  extractAndStore, extractDocumentAndStore, getRfq, getRfqDocument, listRfqs, type Extractor,
} from "../rfqs/service.js";

export interface RfqRoutesOptions {
  db: Db;
  extractor: Extractor;
}

export const rfqRoutes: FastifyPluginAsyncZod<RfqRoutesOptions> = async (app, { db, extractor }) => {
  app.post(
    "/v1/rfqs/extract",
    {
      preHandler: requirePermission("editRfqs"),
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
      const rfq = await extractAndStore(db, extractor, req.organizationId, req.user.id, req.body.text);
      return reply.code(201).send(rfq);
    },
  );

  app.post(
    "/v1/rfqs/extract-document",
    {
      preHandler: requirePermission("editRfqs"),
      // base64 makes a 5 MB file about 6.7 MB of JSON
      bodyLimit: 7_500_000,
      schema: {
        tags: ["RFQs"],
        summary: "Create an RFQ from a PDF, Excel file or image and extract its fields with AI",
        description:
          "Stores the file, gets its text (AI transcription; Excel files are read by code), then extracts fields from it like /v1/rfqs/extract. " +
          "If the document can't be read the RFQ is kept as extraction_failed (502 includes its id).",
        body: ExtractDocumentBody,
        response: { 201: RfqDetail, 400: ErrorResponse, 401: ErrorResponse, 403: ErrorResponse, 413: ErrorResponse, 502: ErrorResponse },
      },
    },
    async (req, reply) => {
      const bytes = Buffer.from(req.body.data, "base64");
      const rfq = await extractDocumentAndStore(db, extractor, req.organizationId, req.user.id, { fileName: req.body.fileName, bytes });
      return reply.code(201).send(rfq);
    },
  );

  app.get(
    "/v1/rfqs/:id/document",
    {
      schema: {
        tags: ["RFQs"],
        summary: "Download the file an RFQ was created from",
        params: RfqIdParams,
        response: { 400: ErrorResponse, 401: ErrorResponse, 403: ErrorResponse, 404: ErrorResponse },
      },
    },
    async (req, reply) => {
      const doc = await getRfqDocument(db, req.organizationId, req.params.id);
      return reply
        .type(doc.mimeType)
        .header("content-disposition", `inline; filename="${doc.fileName.replace(/[^\w. -]/g, "_")}"`)
        .header("x-content-type-options", "nosniff")
        .header("cache-control", "private, no-store")
        .send(doc.data as never); // binary body; the zod response schemas only describe errors
    },
  );

  app.get(
    "/v1/rfqs",
    {
      schema: {
        tags: ["RFQs"],
        summary: "Search and filter RFQs, newest first or by due date",
        querystring: ListQuery,
        response: { 200: RfqList, 401: ErrorResponse, 403: ErrorResponse, 400: ErrorResponse },
      },
    },
    async (req) => listRfqs(db, req.organizationId, req.user.id, req.query),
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
      preHandler: [requirePermission("editRfqs"), requireOpenRfq(db, "rfq")],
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

  const errors = { 400: ErrorResponse, 401: ErrorResponse, 403: ErrorResponse, 404: ErrorResponse, 409: ErrorResponse };
  const actor = (req: FastifyRequest) => ({ id: req.user.id, role: req.memberRole });

  app.put(
    "/v1/rfqs/:id/plan",
    {
      preHandler: requirePermission("editRfqs"),
      schema: {
        tags: ["RFQs"],
        summary: "Change an RFQ's owner, priority or due date",
        description:
          "Only the fields sent are changed. Owners, admins and sales managers assign anyone who can work on RFQs; " +
          "sales reps can take an unassigned RFQ or release their own.",
        params: RfqIdParams,
        body: PlanBody,
        response: { 200: RfqDetail, ...errors, 422: ErrorResponse },
      },
    },
    async (req) => planRfq(db, req.organizationId, actor(req), req.params.id, req.body),
  );

  app.post(
    "/v1/rfqs/:id/close",
    {
      preHandler: requirePermission("editRfqs"),
      schema: {
        tags: ["RFQs"],
        summary: "Close an RFQ as won, lost, cancelled or closed",
        description:
          "Won needs an issued quote; the others need a reason. While closed, the RFQ's details, matches and quotes " +
          "can't be changed (409 RFQ_CLOSED).",
        params: RfqIdParams,
        body: OutcomeBody,
        response: { 200: RfqDetail, ...errors },
      },
    },
    async (req) => closeRfq(db, req.organizationId, actor(req), req.params.id, req.body),
  );

  app.post(
    "/v1/rfqs/:id/reopen",
    {
      preHandler: requirePermission("editRfqs"),
      schema: {
        tags: ["RFQs"],
        summary: "Reopen a closed RFQ and clear its outcome",
        params: RfqIdParams,
        response: { 200: RfqDetail, ...errors },
      },
    },
    async (req) => reopenRfq(db, req.organizationId, actor(req), req.params.id),
  );
};
