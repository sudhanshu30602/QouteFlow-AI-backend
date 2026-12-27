import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { ActivityList, ActivityQuery, RfqActivityQuery } from "../audit/schemas.js";
import { listActivity, rfqActivity } from "../audit/service.js";
import { requirePermission } from "../auth/hooks.js";
import type { Db } from "../db/client.js";
import { ErrorResponse, RfqIdParams } from "../rfqs/schemas.js";

const errors = { 400: ErrorResponse, 401: ErrorResponse, 403: ErrorResponse };

/** Read only on purpose: events are written by the actions themselves. */
export const activityRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  app.get(
    "/v1/activity",
    {
      preHandler: requirePermission("viewActivity"),
      schema: { tags: ["Activity"], summary: "Who did what in the workspace, newest first", querystring: ActivityQuery, response: { 200: ActivityList, ...errors } },
    },
    async (req) => listActivity(db, req.organizationId, req.query),
  );

  app.get(
    "/v1/rfqs/:id/activity",
    {
      schema: {
        tags: ["Activity"],
        summary: "An RFQ's history, including its matches, quotes, emails and follow-ups",
        params: RfqIdParams,
        querystring: RfqActivityQuery,
        response: { 200: ActivityList, ...errors, 404: ErrorResponse },
      },
    },
    async (req) => rfqActivity(db, req.organizationId, req.params.id, req.query),
  );
};
