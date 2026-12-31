import { and, count, desc, eq, isNull, lt, lte } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { z } from "zod";
import type { Db } from "../db/client.js";
import { followUps, memberships, notifications, quotes, rfqs } from "../db/schema.js";
import { formatQuoteNumber } from "../quotes/service.js";
import { NotFoundError } from "../rfqs/service.js";
import type { NotificationDto, NotificationListDto, NotificationQuery, Preferences } from "./schemas.js";

/** The person asking. Every query here is limited to their own notifications. */
interface Me {
  id: string;
  organizationId: string;
}

const mine = (me: Me) => and(eq(notifications.userId, me.id), eq(notifications.organizationId, me.organizationId));

export async function countUnread(db: Db, me: Me) {
  const [row] = await db.select({ unread: count() }).from(notifications).where(and(mine(me), isNull(notifications.readAt)));
  return { unread: row!.unread };
}

const actor = alias(memberships, "actor");

export async function listNotifications(db: Db, me: Me, q: z.infer<typeof NotificationQuery>): Promise<NotificationListDto> {
  const rows = await db
    .select({
      n: notifications, actorEmail: actor.email, customer: rfqs.customerCompany, reference: rfqs.rfqReference, quoteNumber: quotes.number, title: followUps.title,
    })
    .from(notifications)
    .innerJoin(rfqs, eq(rfqs.id, notifications.rfqId))
    .leftJoin(quotes, eq(quotes.id, notifications.quoteId))
    .leftJoin(followUps, eq(followUps.id, notifications.followUpId))
    .leftJoin(actor, and(eq(actor.userId, notifications.actorId), eq(actor.organizationId, notifications.organizationId)))
    .where(and(mine(me), q.unread ? isNull(notifications.readAt) : undefined, q.before ? lt(notifications.id, q.before) : undefined))
    .orderBy(desc(notifications.id))
    .limit(q.limit + 1);
  const page = rows.slice(0, q.limit);
  return {
    items: page.map(({ n, ...r }): NotificationDto => ({
      id: n.id,
      kind: n.kind,
      at: n.createdAt.toISOString(),
      read: n.readAt !== null,
      actor: n.actorId ? { id: n.actorId, email: r.actorEmail } : null,
      rfq: { id: n.rfqId, customer: r.customer, reference: r.reference },
      quote: n.quoteId && r.quoteNumber !== null ? { id: n.quoteId, number: formatQuoteNumber(r.quoteNumber), version: n.details.version ?? null } : null,
      followUp: n.followUpId && r.title !== null ? { id: n.followUpId, title: r.title } : null,
      decision: n.details.decision ?? null,
      dueDate: n.details.dueDate ?? null,
    })),
    unread: (await countUnread(db, me)).unread,
    nextBefore: rows.length > q.limit ? page.at(-1)!.n.id : null,
  };
}

/** Someone else's notification looks the same as one that doesn't exist. */
export async function markRead(db: Db, me: Me, id: number, read: boolean) {
  const changed = await db
    .update(notifications)
    .set({ readAt: read ? new Date() : null })
    .where(and(mine(me), eq(notifications.id, id)))
    .returning({ id: notifications.id });
  if (!changed.length) throw new NotFoundError("Notification");
  return countUnread(db, me);
}

export async function markAllRead(db: Db, me: Me, upTo: number) {
  await db.update(notifications).set({ readAt: new Date() }).where(and(mine(me), isNull(notifications.readAt), lte(notifications.id, upTo)));
  return countUnread(db, me);
}

const ownMembership = (me: Me) => and(eq(memberships.userId, me.id), eq(memberships.organizationId, me.organizationId));

export async function getPreferences(db: Db, me: Me): Promise<z.infer<typeof Preferences>> {
  const [row] = await db.select({ muted: memberships.mutedNotifications }).from(memberships).where(ownMembership(me));
  return row!;
}

/** Applies to new notifications; the ones already there stay. */
export async function savePreferences(db: Db, me: Me, { muted }: z.infer<typeof Preferences>) {
  await db.update(memberships).set({ mutedNotifications: [...new Set(muted)] }).where(ownMembership(me));
  return getPreferences(db, me);
}
