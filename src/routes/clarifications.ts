import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { requirePermission } from "../auth/hooks.js";
import type { Clarifier } from "../clarifications/draft.js";
import { AnswerBody, AnswerParams, ClarificationList, Draft, DraftBody, SentBody } from "../clarifications/schemas.js";
import { draftClarification, listClarifications, recordAnswer, recordSent } from "../clarifications/service.js";
import type { Db } from "../db/client.js";
import { requireOpenRfq } from "../rfqs/pipeline.js";
import { ErrorResponse, RfqIdParams } from "../rfqs/schemas.js";

const read = { 400: ErrorResponse, 401: ErrorResponse, 403: ErrorResponse, 404: ErrorResponse };
const write = { ...read, 409: ErrorResponse };
const tags = ["Clarifications"];

export const clarificationRoutes: FastifyPluginAsyncZod<{ db: Db; clarifier?: Clarifier }> = async (app, { db, clarifier }) => {
  const mayEdit = requirePermission("editRfqs");

  app.get(
    "/v1/rfqs/:id/clarifications",
    { schema: { tags, summary: "Questions sent to the customer, with their answers", params: RfqIdParams, response: { 200: ClarificationList, ...read } } },
    async (req) => listClarifications(db, req.organizationId, req.params.id),
  );

  app.post(
    "/v1/rfqs/:id/clarifications/draft",
    {
      preHandler: [mayEdit, requireOpenRfq(db, "rfq")],
      schema: {
        tags,
        summary: "Suggest a message that asks the RFQ's open questions",
        description: "Saves and sends nothing. The AI only words the questions; if it isn't available they are used as they are (see wording).",
        params: RfqIdParams,
        body: DraftBody,
        response: { 200: Draft, ...write },
      },
    },
    async (req) =>
      draftClarification(db, clarifier, req.organizationId, req.params.id, req.body.questions, (info, message) => req.log.warn(info, message)),
  );

  app.post(
    "/v1/rfqs/:id/clarifications",
    {
      preHandler: mayEdit,
      schema: {
        tags,
        summary: "Record a message a person sent to the customer",
        description: "Only a record: QuoteFlow doesn't send it.",
        params: RfqIdParams,
        body: SentBody,
        response: { 201: ClarificationList, ...write },
      },
    },
    async (req, reply) => reply.code(201).send(await recordSent(db, req.organizationId, req.user.id, req.params.id, req.body)),
  );

  app.post(
    "/v1/rfqs/:id/clarifications/:clarificationId/answer",
    {
      preHandler: mayEdit,
      schema: {
        tags,
        summary: "Record the customer's answer and settle questions",
        params: AnswerParams,
        body: AnswerBody,
        response: { 200: ClarificationList, ...write },
      },
    },
    async (req) => recordAnswer(db, req.organizationId, req.user.id, req.params.id, req.params.clarificationId, req.body),
  );
};
