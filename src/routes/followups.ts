import type { FastifyRequest } from "fastify";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { requirePermission } from "../auth/hooks.js";
import type { Db } from "../db/client.js";
import {
  CompleteBody, FollowUp, FollowUpBody, FollowUpChange, FollowUpList, FollowUpParams, FollowUpQuery, NoteBody, Timeline,
} from "../followups/schemas.js";
import {
  addNote, cancelFollowUp, changeFollowUp, completeFollowUp, createFollowUp, getTimeline, listFollowUps,
} from "../followups/service.js";
import { ErrorResponse, RfqIdParams } from "../rfqs/schemas.js";

const read = { 400: ErrorResponse, 401: ErrorResponse, 403: ErrorResponse };
const write = { ...read, 404: ErrorResponse, 409: ErrorResponse, 422: ErrorResponse };
const tags = ["Follow-ups"];

export const followUpRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  const preHandler = requirePermission("editRfqs");
  const actor = (req: FastifyRequest) => ({ id: req.user.id, role: req.memberRole });

  app.get(
    "/v1/follow-ups",
    { schema: { tags, summary: "Follow-ups across all RFQs, with counts", querystring: FollowUpQuery, response: { 200: FollowUpList, ...read } } },
    async (req) => listFollowUps(db, req.organizationId, req.user.id, req.query),
  );

  app.get(
    "/v1/rfqs/:id/timeline",
    {
      schema: {
        tags,
        summary: "An RFQ's open follow-ups, and its notes, emails and completed follow-ups",
        params: RfqIdParams,
        response: { 200: Timeline, ...read, 404: ErrorResponse },
      },
    },
    async (req) => getTimeline(db, req.organizationId, req.params.id),
  );

  app.post(
    "/v1/rfqs/:id/notes",
    {
      preHandler,
      schema: {
        tags,
        summary: "Record a note, call, meeting or customer message",
        description: "Notes can't be changed or deleted. Allowed on closed RFQs.",
        params: RfqIdParams,
        body: NoteBody,
        response: { 201: Timeline, ...write },
      },
    },
    async (req, reply) => reply.code(201).send(await addNote(db, req.organizationId, req.user.id, req.params.id, req.body)),
  );

  app.post(
    "/v1/rfqs/:id/follow-ups",
    {
      preHandler,
      schema: { tags, summary: "Plan a follow-up on an open RFQ", params: RfqIdParams, body: FollowUpBody, response: { 201: FollowUp, ...write } },
    },
    async (req, reply) => reply.code(201).send(await createFollowUp(db, req.organizationId, actor(req), req.params.id, req.body)),
  );

  app.put(
    "/v1/follow-ups/:id",
    {
      preHandler,
      schema: { tags, summary: "Change an open follow-up; only the fields sent", params: FollowUpParams, body: FollowUpChange, response: { 200: FollowUp, ...write } },
    },
    async (req) => changeFollowUp(db, req.organizationId, actor(req), req.params.id, req.body),
  );

  app.post(
    "/v1/follow-ups/:id/complete",
    {
      preHandler,
      schema: {
        tags,
        summary: "Complete a follow-up, and optionally plan the next one",
        description: "Records who completed it and when. 409 FOLLOW_UP_FINISHED if someone already did.",
        params: FollowUpParams,
        body: CompleteBody,
        response: { 200: FollowUp, ...write },
      },
    },
    async (req) => completeFollowUp(db, req.organizationId, actor(req), req.params.id, req.body),
  );

  app.post(
    "/v1/follow-ups/:id/cancel",
    { preHandler, schema: { tags, summary: "Cancel an open follow-up; it is kept, not deleted", params: FollowUpParams, response: { 200: FollowUp, ...write } } },
    async (req) => cancelFollowUp(db, req.organizationId, actor(req), req.params.id),
  );
};
