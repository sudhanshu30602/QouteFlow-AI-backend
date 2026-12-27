import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { Db } from "../db/client.js";
import { InvitationParams, InviteBody, MemberParams, Team, UpdateMemberBody } from "../organizations/schemas.js";
import { getTeam, invite, revokeInvitation, updateMember } from "../organizations/service.js";
import { ErrorResponse } from "../rfqs/schemas.js";

const errors = { 400: ErrorResponse, 401: ErrorResponse, 403: ErrorResponse, 404: ErrorResponse, 409: ErrorResponse };

export const teamRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  const actor = (req: { user: { id: string }; memberRole: Parameters<typeof invite>[2]["role"] }) => ({ id: req.user.id, role: req.memberRole });

  app.get(
    "/v1/team",
    { schema: { tags: ["Team"], summary: "Members and open invitations", response: { 200: Team, ...errors } } },
    async (req) => getTeam(db, req.organizationId, req.user.id),
  );

  app.post(
    "/v1/team/invitations",
    {
      schema: {
        tags: ["Team"],
        summary: "Invite someone by email (owners and admins)",
        description: "No email is sent: the person signs up or signs in with this email and accepts. Only an owner can invite an owner.",
        body: InviteBody,
        response: { 201: Team, ...errors },
      },
    },
    async (req, reply) => reply.code(201).send(await invite(db, req.organizationId, actor(req), req.body.email, req.body.role)),
  );

  app.post(
    "/v1/team/invitations/:id/revoke",
    {
      schema: { tags: ["Team"], summary: "Cancel an open invitation", params: InvitationParams, response: { 200: Team, ...errors } },
    },
    async (req) => revokeInvitation(db, req.organizationId, actor(req), req.params.id),
  );

  app.put(
    "/v1/team/members/:userId",
    {
      schema: {
        tags: ["Team"],
        summary: "Change a member's role, or turn their access off or on",
        description: "You can't change yourself, and the workspace always keeps one active owner.",
        params: MemberParams,
        body: UpdateMemberBody,
        response: { 200: Team, ...errors },
      },
    },
    async (req) => updateMember(db, req.organizationId, actor(req), req.params.userId, req.body),
  );
};
