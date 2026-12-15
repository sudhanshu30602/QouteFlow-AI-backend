import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { Db } from "../db/client.js";
import { CreateOrganizationBody, Me, Membership } from "../organizations/schemas.js";
import { createOrganization, findMembership } from "../organizations/service.js";
import { ErrorResponse } from "../rfqs/schemas.js";

/** Routes for signed-in users who may not have an organization yet. */
export const accountRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  app.get(
    "/v1/me",
    {
      schema: {
        tags: ["Account"],
        summary: "Get the signed-in user and their organization",
        response: { 200: Me, 401: ErrorResponse },
      },
    },
    async (req) => ({ ...req.user, membership: await findMembership(db, req.user.id) }),
  );

  app.post(
    "/v1/organizations",
    {
      schema: {
        tags: ["Account"],
        summary: "Create an organization and become its owner",
        body: CreateOrganizationBody,
        response: { 201: Membership, 400: ErrorResponse, 401: ErrorResponse, 409: ErrorResponse },
      },
    },
    async (req, reply) => reply.code(201).send(await createOrganization(db, req.user.id, req.body.name)),
  );
};
