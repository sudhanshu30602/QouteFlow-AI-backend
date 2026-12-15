import { eq } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { memberships, organizations } from "../db/schema.js";
import type { MembershipDto } from "./schemas.js";

export class AlreadyMemberError extends Error {
  constructor() {
    super("You already belong to an organization");
    this.name = "AlreadyMemberError";
  }
}

export async function findMembership(db: Db, userId: string): Promise<MembershipDto | null> {
  const [row] = await db
    .select({ role: memberships.role, id: organizations.id, name: organizations.name })
    .from(memberships)
    .innerJoin(organizations, eq(organizations.id, memberships.organizationId))
    .where(eq(memberships.userId, userId));
  return row ? { role: row.role, organization: { id: row.id, name: row.name } } : null;
}

/** Creates an organization with the caller as owner. Both rows are saved, or neither. */
export async function createOrganization(db: Db, userId: string, name: string): Promise<MembershipDto> {
  return db.transaction(async (tx) => {
    const [org] = await tx.insert(organizations).values({ name }).returning();
    // The primary key on user_id decides between two simultaneous requests.
    const [member] = await tx
      .insert(memberships)
      .values({ userId, organizationId: org!.id, role: "owner" })
      .onConflictDoNothing()
      .returning();
    if (!member) throw new AlreadyMemberError(); // rolls the organization back
    return { role: member.role, organization: { id: org!.id, name: org!.name } };
  });
}
