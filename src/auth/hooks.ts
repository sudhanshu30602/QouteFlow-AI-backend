import type { FastifyRequest } from "fastify";
import { and, eq, isNull } from "drizzle-orm";
import { memberships } from "../db/schema.js";
import { assertCan, type Permission, type Role } from "./permissions.js";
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
    memberRole: Role;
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

/** The member's access was turned off by an admin. */
export class AccessTurnedOffError extends Error {
  constructor() {
    super("Your access to this workspace was turned off. Ask an admin to turn it back on.");
    this.name = "AccessTurnedOffError";
  }
}

/** Route guard: 403 unless the member's role allows `permission`. */
export const requirePermission = (permission: Permission) => async (req: FastifyRequest) =>
  assertCan(req.memberRole, permission);

/** Runs after authenticate. The organization comes from the database, never from the client. */
export const requireOrganization = (db: Db) => async (req: FastifyRequest) => {
  const membership = await findMembership(db, req.user.id);
  if (!membership) throw new NoOrganizationError();
  if (membership.deactivated) throw new AccessTurnedOffError();
  if (!membership.email && req.user.email) {
    // Members who joined before emails were stored get theirs filled in on their next request.
    await db
      .update(memberships)
      .set({ email: req.user.email.toLowerCase() })
      .where(and(eq(memberships.userId, req.user.id), isNull(memberships.email)));
  }
  req.organizationId = membership.organization.id;
  req.memberRole = membership.role;
};
