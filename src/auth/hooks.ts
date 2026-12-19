import type { FastifyRequest } from "fastify";
import type { Db } from "../db/client.js";
import { findMembership } from "../organizations/service.js";
import { UnauthorizedError, type AuthUser, type TokenVerifier } from "./verify.js";

declare module "fastify" {
  interface FastifyRequest {
    /** Signed-in user. Set on every /v1 route. */
    user: AuthUser;
    /** Tenant for this request. Set on organization routes; every query must be scoped by it. */
    organizationId: string;
    /** The user's role in that organization. */
    memberRole: "owner" | "member";
  }
}

/** Signed in, but not part of any organization yet. */
export class NoOrganizationError extends Error {
  constructor() {
    super("Create an organization first");
    this.name = "NoOrganizationError";
  }
}

export const authenticate = (verify: TokenVerifier) => async (req: FastifyRequest) => {
  const token = /^Bearer +(\S+)$/i.exec(req.headers.authorization ?? "")?.[1];
  if (!token) throw new UnauthorizedError();
  req.user = await verify(token);
};

/** Runs after authenticate. The organization comes from the database, never from the client. */
export const requireOrganization = (db: Db) => async (req: FastifyRequest) => {
  const membership = await findMembership(db, req.user.id);
  if (!membership) throw new NoOrganizationError();
  req.organizationId = membership.organization.id;
  req.memberRole = membership.role;
};
