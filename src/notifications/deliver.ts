import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, lt, ne, notExists, sql } from "drizzle-orm";
import { PERMISSIONS } from "../auth/permissions.js";
import type { Action } from "../audit/record.js";
import type { Db } from "../db/client.js";
import { auditEvents, followUps, memberships, notifications, notifiedEvents, quotes, quoteVersions, rfqs } from "../db/schema.js";
import type { NotificationDetails, NotificationKind } from "./schemas.js";

/**
 * Creating notifications (F18). They are made from the audit trail after the change is committed, never
 * inside its transaction: a failure here can't undo business work, and the event waits for the next run.
 */

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Event = typeof auditEvents.$inferSelect;
interface Draft {
  kind: NotificationKind;
  userIds: string[];
  rfqId: string;
  quoteId?: string;
  followUpId?: string;
  details?: NotificationDetails;
}

const WATCHED: Action[] = [
  "rfq.planned", "follow_up.planned", "follow_up.changed", "quote.submitted", "quote.approved", "quote.rejected", "quote.changes_requested",
];
/** Older events are no longer news, for example after a long outage. */
const MAX_AGE = sql`now() - interval '7 days'`;
const BATCH = 200;

const changedTo = (event: Event, field: string) => {
  const to = event.changes.find((c) => c.field === field)?.to;
  return typeof to === "string" ? to : null;
};

/** Who should hear about an event. null if nobody, or if it has been overtaken since. */
async function draftFor(tx: Tx, event: Event): Promise<Draft | null> {
  const { rfqId, entityId, organizationId } = event;
  if (!rfqId) return null;
  switch (event.action) {
    case "rfq.planned": {
      const ownerId = changedTo(event, "ownerId");
      if (!ownerId) return null;
      const [still] = await tx.select({ id: rfqs.id }).from(rfqs).where(and(eq(rfqs.id, rfqId), eq(rfqs.ownerId, ownerId), isNull(rfqs.outcome)));
      return still ? { kind: "rfq_assigned", userIds: [ownerId], rfqId } : null;
    }
    case "follow_up.planned":
    case "follow_up.changed": {
      const assigneeId = changedTo(event, "assigneeId");
      if (!assigneeId) return null;
      const [still] = await tx
        .select({ dueDate: followUps.dueDate })
        .from(followUps)
        .where(and(eq(followUps.id, entityId), eq(followUps.assigneeId, assigneeId), eq(followUps.status, "open")));
      return still ? { kind: "follow_up_assigned", userIds: [assigneeId], rfqId, followUpId: entityId, details: { dueDate: still.dueDate } } : null;
    }
    case "quote.submitted": {
      const version = Number(event.details.version);
      const [still] = await tx
        .select({ id: quoteVersions.id })
        .from(quoteVersions)
        .where(and(eq(quoteVersions.quoteId, entityId), eq(quoteVersions.version, version), eq(quoteVersions.status, "pending_approval")));
      if (!still) return null;
      const approvers = await tx
        .select({ id: memberships.userId })
        .from(memberships)
        .where(and(eq(memberships.organizationId, organizationId), inArray(memberships.role, [...PERMISSIONS.approveQuotes])));
      return { kind: "approval_requested", userIds: approvers.map((a) => a.id), rfqId, quoteId: entityId, details: { version } };
    }
    case "quote.approved":
    case "quote.rejected":
    case "quote.changes_requested": {
      const [submitted] = await tx
        .select({ by: auditEvents.actorId })
        .from(auditEvents)
        .where(and(eq(auditEvents.rfqId, rfqId), eq(auditEvents.entityId, entityId), eq(auditEvents.action, "quote.submitted"), lt(auditEvents.id, event.id)))
        .orderBy(desc(auditEvents.id))
        .limit(1);
      if (!submitted?.by) return null;
      const decision = event.action.slice("quote.".length) as NonNullable<NotificationDetails["decision"]>;
      return { kind: "approval_decided", userIds: [submitted.by], rfqId, quoteId: entityId, details: { decision, version: Number(event.details.version) } };
    }
    default:
      return null;
  }
}

const wants = (kind: NotificationKind) => sql`not (${kind} = any(${memberships.mutedNotifications}))`;

/** Claims the event and creates its notifications together, so a retry or a second server can't repeat them. */
async function deliverOne(db: Db, event: Event) {
  await db.transaction(async (tx) => {
    const claimed = await tx.insert(notifiedEvents).values({ eventId: event.id }).onConflictDoNothing().returning();
    if (!claimed.length) return;
    const draft = await draftFor(tx, event);
    // Nobody is told about their own action.
    const userIds = draft?.userIds.filter((id) => id !== event.actorId) ?? [];
    if (!draft || !userIds.length) return;
    const recipients = await tx
      .select({ id: memberships.userId })
      .from(memberships)
      .where(
        and(
          eq(memberships.organizationId, event.organizationId), inArray(memberships.userId, userIds), isNull(memberships.deactivatedAt), wants(draft.kind),
        ),
      );
    if (!recipients.length) return;
    // At most one unread notification per kind and subject: the newest.
    await tx.delete(notifications).where(
      and(
        inArray(notifications.userId, recipients.map((r) => r.id)), eq(notifications.kind, draft.kind), eq(notifications.rfqId, draft.rfqId),
        draft.followUpId ? eq(notifications.followUpId, draft.followUpId) : undefined, isNull(notifications.readAt),
      ),
    );
    await tx.insert(notifications).values(
      recipients.map(({ id }) => ({
        organizationId: event.organizationId, userId: id, kind: draft.kind, dedupeKey: `event:${event.id}`, actorId: event.actorId,
        rfqId: draft.rfqId, quoteId: draft.quoteId, followUpId: draft.followUpId, details: draft.details ?? {}, createdAt: event.createdAt,
      })),
    );
  });
}

export type OnError = (err: unknown, eventId?: number) => void;

/** Handles every waiting event. One that fails doesn't stop the others and is tried again next time. */
export async function deliverEvents(db: Db, onError: OnError) {
  for (let after = 0; ; ) {
    const events = await db
      .select()
      .from(auditEvents)
      .where(
        and(
          gt(auditEvents.createdAt, MAX_AGE), inArray(auditEvents.action, WATCHED), gt(auditEvents.id, after),
          notExists(db.select({ one: sql`1` }).from(notifiedEvents).where(eq(notifiedEvents.eventId, auditEvents.id))),
        ),
      )
      .orderBy(asc(auditEvents.id))
      .limit(BATCH);
    for (const event of events) {
      try {
        await deliverOne(db, event);
      } catch (err) {
        onError(err, event.id);
      }
    }
    if (events.length < BATCH) return;
    after = events.at(-1)!.id;
  }
}

/** Date reminders: one per person, subject and due date. Moving the date allows a new one. Dates are UTC, like everywhere else. */
export async function remindDue(db: Db) {
  const today = sql`(now() at time zone 'UTC')::date`;
  const key = (kind: NotificationKind, id: typeof rfqs.id | typeof followUps.id, due: typeof rfqs.dueDate | typeof followUps.dueDate) =>
    sql<string>`${kind}::text || ':' || ${id}::text || ':' || ${due}::text`;
  const unsent = (dedupeKey: ReturnType<typeof key>) =>
    notExists(
      db.select({ one: sql`1` }).from(notifications).where(and(eq(notifications.userId, memberships.userId), eq(notifications.dedupeKey, dedupeKey))),
    );

  const lateKey = key("follow_up_overdue", followUps.id, followUps.dueDate);
  const late = await db
    .select({ organizationId: followUps.organizationId, userId: memberships.userId, rfqId: followUps.rfqId, followUpId: followUps.id, dueDate: followUps.dueDate, dedupeKey: lateKey })
    .from(followUps)
    .innerJoin(rfqs, and(eq(rfqs.id, followUps.rfqId), isNull(rfqs.outcome)))
    .innerJoin(memberships, and(eq(memberships.userId, followUps.assigneeId), eq(memberships.organizationId, followUps.organizationId)))
    .where(and(eq(followUps.status, "open"), sql`${followUps.dueDate} < ${today}`, isNull(memberships.deactivatedAt), wants("follow_up_overdue"), unsent(lateKey)))
    .limit(BATCH);

  const dueKey = key("rfq_due", rfqs.id, rfqs.dueDate);
  const due = await db
    .select({ organizationId: rfqs.organizationId, userId: memberships.userId, rfqId: rfqs.id, dueDate: rfqs.dueDate, dedupeKey: dueKey })
    .from(rfqs)
    .innerJoin(memberships, and(eq(memberships.userId, rfqs.ownerId), eq(memberships.organizationId, rfqs.organizationId)))
    .where(
      and(
        isNull(rfqs.outcome), isNotNull(rfqs.dueDate), sql`${rfqs.dueDate} <= ${today} + 1`, isNull(memberships.deactivatedAt), wants("rfq_due"), unsent(dueKey),
        // The date is for our quote, so an issued one settles it.
        notExists(
          db.select({ one: sql`1` }).from(quotes).innerJoin(quoteVersions, eq(quoteVersions.quoteId, quotes.id))
            .where(and(eq(quotes.rfqId, rfqs.id), eq(quoteVersions.status, "issued"))),
        ),
      ),
    )
    .limit(BATCH);

  const rows = [
    ...late.map(({ dueDate, ...r }) => ({ ...r, kind: "follow_up_overdue" as const, details: { dueDate } })),
    ...due.map(({ dueDate, ...r }) => ({ ...r, kind: "rfq_due" as const, details: { dueDate: dueDate! } })),
  ];
  if (!rows.length) return;
  await db.transaction(async (tx) => {
    for (const r of rows) {
      // A moved date replaces the unread reminder for the old one.
      await tx.delete(notifications).where(
        and(
          eq(notifications.userId, r.userId), eq(notifications.kind, r.kind), eq(notifications.rfqId, r.rfqId), isNull(notifications.readAt),
          "followUpId" in r ? eq(notifications.followUpId, r.followUpId) : undefined, ne(notifications.dedupeKey, r.dedupeKey),
        ),
      );
    }
    await tx.insert(notifications).values(rows).onConflictDoNothing();
  });
}

/**
 * Runs in the background: `kick` after a change, `sweep` on a timer. Never throws, and never runs twice at
 * once in this process; a kick during a run causes one more run.
 */
export function createNotifier(db: Db, onError: OnError) {
  let running: Promise<void> | null = null;
  let again = false;
  let dates = false;
  const run = async () => {
    do {
      again = false;
      const withDates = dates;
      dates = false;
      try {
        await deliverEvents(db, onError);
        if (withDates) await remindDue(db);
      } catch (err) {
        onError(err);
      }
    } while (again);
    running = null;
  };
  const kick = () => {
    again = true;
    return (running ??= run());
  };
  return {
    kick,
    sweep: () => {
      dates = true;
      return kick();
    },
  };
}
