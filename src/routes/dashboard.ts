import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { Dashboard } from "../dashboard/schemas.js";
import { getDashboard } from "../dashboard/service.js";
import type { Db } from "../db/client.js";
import { ErrorResponse } from "../rfqs/schemas.js";

export const dashboardRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  app.get(
    "/v1/dashboard",
    {
      schema: {
        tags: ["Dashboard"],
        summary: "Open work, quote values and recent results",
        description: "Only counts and totals of what every member can already see in the RFQ, quote and follow-up lists.",
        response: { 200: Dashboard, 401: ErrorResponse, 403: ErrorResponse },
      },
    },
    async (req) => getDashboard(db, req.organizationId, req.user.id),
  );
};
