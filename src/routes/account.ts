import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { Db } from "../db/client.js";
import { CreateOrganizationBody, InvitationParams, Me, Membership } from "../organizations/schemas.js";
import { acceptInvitation, createOrganization, findMembership, pendingInvitations } from "../organizations/service.js";
import { ErrorResponse } from "../rfqs/schemas.js";

/** Routes for signed-in users who may not have an organization yet. */
export const accountRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  app.get(
    "/v1/me",
    {
      schema: {
        tags: ["Account"],
        summary: "Get the signed-in user, their organization, and invitations waiting for them",
        response: { 200: Me, 401: ErrorResponse },
      },
    },
    async (req) => {
      const found = await findMembership(db, req.user.id);
      const membership = found && { role: found.role, permissions: found.permissions, deactivated: found.deactivated, organization: found.organization };
      return { ...req.user, membership, invitations: membership ? [] : await pendingInvitations(db, req.user.email) };
    },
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
    async (req, reply) => reply.code(201).send(await createOrganization(db, req.user.id, req.user.email, req.body.name)),
  );

  app.post(
    "/v1/invitations/:id/accept",
    {
      schema: {
        tags: ["Account"],
        summary: "Join the organization that invited your email",
        params: InvitationParams,
        response: { 201: Membership, 401: ErrorResponse, 404: ErrorResponse, 409: ErrorResponse },
      },
    },
    async (req, reply) => reply.code(201).send(await acceptInvitation(db, req.user.id, req.user.email, req.params.id)),
  );
};
