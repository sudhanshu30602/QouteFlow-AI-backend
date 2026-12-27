import { and, asc, eq, isNull, ne, sql } from "drizzle-orm";
import { assertCan, permissionsOf, type Role } from "../auth/permissions.js";
import { record } from "../audit/record.js";
import type { Db } from "../db/client.js";
import { invitations, memberships, organizations } from "../db/schema.js";
import { NotFoundError } from "../rfqs/service.js";
import type { MembershipDto, TeamDto } from "./schemas.js";

export class AlreadyMemberError extends Error {
  constructor() {
    super("You already belong to an organization");
    this.name = "AlreadyMemberError";
  }
}

/** A team change that breaks a rule (e.g. removing the last owner). */
export class TeamError extends Error {
  constructor(
    public readonly statusCode: 403 | 409,
    public readonly code: "FORBIDDEN" | "LAST_OWNER" | "ALREADY_INVITED" | "ALREADY_IN_TEAM" | "SELF_CHANGE",
    message: string,
  ) {
    super(message);
    this.name = "TeamError";
  }
}

const lower = (email: string | null) => email?.trim().toLowerCase() || null;

export async function findMembership(db: Db, userId: string): Promise<(MembershipDto & { email: string | null }) | null> {
  const [row] = await db
    .select({
      role: memberships.role,
      email: memberships.email,
      deactivatedAt: memberships.deactivatedAt,
      id: organizations.id,
      name: organizations.name,
    })
    .from(memberships)
    .innerJoin(organizations, eq(organizations.id, memberships.organizationId))
    .where(eq(memberships.userId, userId));
  if (!row) return null;
  return {
    role: row.role,
    email: row.email,
    permissions: row.deactivatedAt ? [] : permissionsOf(row.role),
    deactivated: row.deactivatedAt !== null,
    organization: { id: row.id, name: row.name },
  };
}

/** Open invitations for this email (shown to signed-in users who have no organization yet). */
export async function pendingInvitations(db: Db, email: string | null) {
  const address = lower(email);
  if (!address) return [];
  const rows = await db
    .select({ id: invitations.id, role: invitations.role, orgId: organizations.id, orgName: organizations.name })
    .from(invitations)
    .innerJoin(organizations, eq(organizations.id, invitations.organizationId))
    .where(and(eq(invitations.email, address), isNull(invitations.acceptedAt), isNull(invitations.revokedAt)))
    .orderBy(asc(invitations.createdAt));
  return rows.map((r) => ({ id: r.id, role: r.role, organization: { id: r.orgId, name: r.orgName } }));
}

const membershipDto = (role: Role, organization: { id: string; name: string }): MembershipDto => ({
  role,
  permissions: permissionsOf(role),
  deactivated: false,
  organization,
});

/** Creates an organization with the caller as owner. Both rows are saved, or neither. */
export async function createOrganization(db: Db, userId: string, email: string | null, name: string) {
  return db.transaction(async (tx) => {
    const [org] = await tx.insert(organizations).values({ name }).returning();
    // The primary key on user_id decides between two simultaneous requests.
    const [member] = await tx
      .insert(memberships)
      .values({ userId, organizationId: org!.id, role: "owner", email: lower(email) })
      .onConflictDoNothing()
      .returning();
    if (!member) throw new AlreadyMemberError(); // rolls the organization back
    await record(tx, { organizationId: org!.id, actorId: userId, action: "team.created", entity: "organization", entityId: org!.id });
    return membershipDto(member.role, { id: org!.id, name: org!.name });
  });
}

/**
 * Joins the organization that invited this email. The email comes from the verified sign-in
 * token, so it relies on Supabase email confirmation being on.
 */
export async function acceptInvitation(db: Db, userId: string, email: string | null, invitationId: string) {
  const address = lower(email);
  return db.transaction(async (tx) => {
    const [inv] = await tx
      .select()
      .from(invitations)
      .where(and(eq(invitations.id, invitationId), isNull(invitations.acceptedAt), isNull(invitations.revokedAt)))
      .for("update");
    // Same answer for "no such invitation" and "not yours", so ids can't be probed.
    if (!inv || !address || inv.email !== address) throw new NotFoundError("Invitation");
    const [member] = await tx
      .insert(memberships)
      .values({ userId, organizationId: inv.organizationId, role: inv.role, email: address })
      .onConflictDoNothing()
      .returning();
    if (!member) throw new AlreadyMemberError();
    await tx.update(invitations).set({ acceptedAt: new Date() }).where(eq(invitations.id, inv.id));
    await record(tx, {
      organizationId: inv.organizationId, actorId: userId, action: "team.joined", entity: "member", entityId: userId, details: { role: inv.role },
    });
    const [org] = await tx.select().from(organizations).where(eq(organizations.id, inv.organizationId));
    return membershipDto(member.role, { id: org!.id, name: org!.name });
  });
}

export async function getTeam(db: Db, organizationId: string, userId: string): Promise<TeamDto> {
  const members = await db
    .select()
    .from(memberships)
    .where(eq(memberships.organizationId, organizationId))
    .orderBy(asc(memberships.createdAt));
  const open = await db
    .select()
    .from(invitations)
    .where(and(eq(invitations.organizationId, organizationId), isNull(invitations.acceptedAt), isNull(invitations.revokedAt)))
    .orderBy(asc(invitations.createdAt));
  return {
    members: members.map((m) => ({
      userId: m.userId,
      email: m.email,
      role: m.role,
      deactivated: m.deactivatedAt !== null,
      isYou: m.userId === userId,
      joinedAt: m.createdAt.toISOString(),
    })),
    invitations: open.map((i) => ({ id: i.id, email: i.email, role: i.role, createdAt: i.createdAt.toISOString() })),
  };
}

/** Only an owner may hand out, change or take away the owner role. */
function checkOwnerRule(actorRole: Role, ...roles: (Role | undefined)[]) {
  if (actorRole !== "owner" && roles.includes("owner")) {
    throw new TeamError(403, "FORBIDDEN", "Only an owner can give or change the owner role");
  }
}

export async function invite(db: Db, organizationId: string, actor: { id: string; role: Role }, email: string, role: Role) {
  assertCan(actor.role, "manageTeam");
  checkOwnerRule(actor.role, role);
  await db.transaction(async (tx) => {
    const [member] = await tx
      .select({ id: memberships.userId })
      .from(memberships)
      .where(and(eq(memberships.organizationId, organizationId), eq(memberships.email, email)));
    if (member) throw new TeamError(409, "ALREADY_IN_TEAM", `${email} is already in the team`);
    const [created] = await tx
      .insert(invitations)
      .values({ organizationId, email, role, invitedBy: actor.id })
      .onConflictDoNothing()
      .returning({ id: invitations.id });
    if (!created) throw new TeamError(409, "ALREADY_INVITED", `${email} already has an open invitation`);
    await record(tx, { organizationId, actorId: actor.id, action: "team.invited", entity: "invitation", entityId: created.id, details: { role } });
  });
  return getTeam(db, organizationId, actor.id);
}

export async function revokeInvitation(db: Db, organizationId: string, actor: { id: string; role: Role }, id: string) {
  assertCan(actor.role, "manageTeam");
  const [inv] = await db
    .select()
    .from(invitations)
    .where(
      and(
        eq(invitations.id, id),
        eq(invitations.organizationId, organizationId),
        isNull(invitations.acceptedAt),
        isNull(invitations.revokedAt),
      ),
    );
  if (!inv) throw new NotFoundError("Invitation");
  checkOwnerRule(actor.role, inv.role);
  await db.transaction(async (tx) => {
    // Checked again here: it may have been accepted or revoked a moment ago.
    const [revoked] = await tx
      .update(invitations)
      .set({ revokedAt: new Date() })
      .where(and(eq(invitations.id, id), isNull(invitations.acceptedAt), isNull(invitations.revokedAt)))
      .returning({ id: invitations.id });
    if (!revoked) throw new NotFoundError("Invitation");
    await record(tx, { organizationId, actorId: actor.id, action: "team.invitation_revoked", entity: "invitation", entityId: id });
  });
  return getTeam(db, organizationId, actor.id);
}

/** Changes a member's role or turns their access off/on. The workspace always keeps an active owner. */
export async function updateMember(
  db: Db,
  organizationId: string,
  actor: { id: string; role: Role },
  userId: string,
  change: { role?: Role; deactivated?: boolean },
) {
  assertCan(actor.role, "manageTeam");
  if (userId === actor.id) throw new TeamError(409, "SELF_CHANGE", "You can't change your own role or access");
  await db.transaction(async (tx) => {
    // Lock the organization's owners so two admins can't each remove "the other" last owner.
    await tx
      .select({ id: memberships.userId })
      .from(memberships)
      .where(and(eq(memberships.organizationId, organizationId), eq(memberships.role, "owner")))
      .for("update");
    const [member] = await tx
      .select()
      .from(memberships)
      .where(and(eq(memberships.userId, userId), eq(memberships.organizationId, organizationId)))
      .for("update");
    if (!member) throw new NotFoundError("Member");
    checkOwnerRule(actor.role, member.role, change.role);

    // Defensive: with self-changes refused, the acting owner always remains, but keep the invariant explicit.
    const losesOwner =
      member.role === "owner" && ((change.role !== undefined && change.role !== "owner") || change.deactivated === true);
    if (losesOwner) {
      const [{ others }] = (await tx
        .select({ others: sql<number>`count(*)::int` })
        .from(memberships)
        .where(
          and(
            eq(memberships.organizationId, organizationId),
            eq(memberships.role, "owner"),
            isNull(memberships.deactivatedAt),
            ne(memberships.userId, userId),
          ),
        )) as [{ others: number }];
      if (!others) throw new TeamError(409, "LAST_OWNER", "The workspace needs at least one active owner");
    }
    await tx
      .update(memberships)
      .set({
        ...(change.role && { role: change.role }),
        ...(change.deactivated !== undefined && { deactivatedAt: change.deactivated ? new Date() : null }),
      })
      .where(eq(memberships.userId, userId));
    const about = { organizationId, actorId: actor.id, entity: "member" as const, entityId: userId };
    if (change.role && change.role !== member.role) {
      await record(tx, { ...about, action: "team.role_changed", changes: [{ field: "role", from: member.role, to: change.role }] });
    }
    if (change.deactivated !== undefined && change.deactivated !== (member.deactivatedAt !== null)) {
      await record(tx, { ...about, action: change.deactivated ? "team.access_off" : "team.access_on" });
    }
  });
  return getTeam(db, organizationId, actor.id);
}
