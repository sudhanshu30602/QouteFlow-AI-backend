import { and, asc, desc, eq, isNull, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { z } from "zod";
import { can, ForbiddenError, type Role } from "../auth/permissions.js";
import { diff, record } from "../audit/record.js";
import type { Db } from "../db/client.js";
import { customers, followUps, memberships, quoteEmails, quotes, quoteVersions, rfqNotes, rfqs } from "../db/schema.js";
import { assertCanWork, assertOpen } from "../rfqs/pipeline.js";
import { InvalidCursorError, NotFoundError } from "../rfqs/service.js";
import type {
  CompleteBody, FollowUpBody, FollowUpChange, FollowUpDto, FollowUpList, FollowUpQuery, NoteBody, TimelineDto,
} from "./schemas.js";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
interface Actor {
  id: string;
  role: Role;
}

/** The follow-up was completed or cancelled before. */
export class FollowUpFinishedError extends Error {
  constructor() {
    super("This follow-up is already finished");
    this.name = "FollowUpFinishedError";
  }
}

const today = sql`(now() at time zone 'UTC')::date`;
const isOpen = eq(followUps.status, "open");
const DUE = {
  overdue: sql`${followUps.dueDate} < ${today}`,
  today: sql`${followUps.dueDate} = ${today}`,
  upcoming: sql`${followUps.dueDate} > ${today}`,
};

// ---------- Reading ----------

const assignee = alias(memberships, "assignee");
const finisher = alias(memberships, "finisher");

function read(db: Db | Tx, where: SQL | undefined, order: SQL[], limit: number) {
  return db
    .select({
      id: followUps.id,
      title: followUps.title,
      dueDate: followUps.dueDate,
      status: followUps.status,
      overdue: sql<boolean>`(${followUps.status} = 'open' and ${DUE.overdue})`,
      assignee: { id: followUps.assigneeId, email: assignee.email, deactivatedAt: assignee.deactivatedAt },
      result: followUps.result,
      finishedAt: followUps.finishedAt,
      finishedBy: finisher.email,
      rfq: { id: rfqs.id, customer: sql<string | null>`coalesce(${customers.name}, ${rfqs.customerCompany})`, reference: rfqs.rfqReference },
      createdAt: followUps.createdAt,
    })
    .from(followUps)
    .innerJoin(rfqs, eq(rfqs.id, followUps.rfqId))
    .innerJoin(assignee, eq(assignee.userId, followUps.assigneeId))
    .leftJoin(finisher, eq(finisher.userId, followUps.finishedBy))
    .leftJoin(customers, eq(customers.id, rfqs.customerId))
    .where(where)
    .orderBy(...order)
    .limit(limit);
}

const toDto = ({ assignee: a, ...r }: Awaited<ReturnType<typeof read>>[number]): FollowUpDto => ({
  ...r,
  assignee: { id: a.id, email: a.email, active: a.deactivatedAt === null },
  finishedAt: r.finishedAt?.toISOString() ?? null,
  createdAt: r.createdAt.toISOString(),
});

async function readOne(db: Db | Tx, organizationId: string, id: string) {
  const [row] = await read(db, and(eq(followUps.organizationId, organizationId), eq(followUps.id, id)), [asc(followUps.id)], 1);
  if (!row) throw new NotFoundError("Follow-up");
  return toDto(row);
}

const CURSOR = /^(\d{4}-\d\d-\d\d)\|([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i;

function readCursor(cursor: string) {
  const [, due = "", id = ""] = CURSOR.exec(Buffer.from(cursor, "base64url").toString()) ?? [];
  const date = new Date(`${due}T00:00:00Z`);
  if (isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== due) throw new InvalidCursorError("Invalid cursor");
  return { due, id };
}

export async function listFollowUps(
  db: Db,
  organizationId: string,
  userId: string,
  q: z.infer<typeof FollowUpQuery>,
): Promise<z.infer<typeof FollowUpList>> {
  const mine = and(
    eq(followUps.organizationId, organizationId),
    q.assignee ? eq(followUps.assigneeId, q.assignee === "me" ? userId : q.assignee) : undefined,
  );
  // Closing an RFQ hides its open follow-ups; reopening brings them back.
  const active = and(mine, isOpen, isNull(rfqs.outcome));
  const open = q.state === "open";
  const after = q.cursor === undefined ? undefined : readCursor(q.cursor);
  const key = sql`(${followUps.dueDate}, ${followUps.id})`;
  const rows = await read(
    db,
    and(
      open ? active : and(mine, eq(followUps.status, "done")),
      q.due && DUE[q.due],
      after && (open ? sql`${key} > (${after.due}::date, ${after.id}::uuid)` : sql`${key} < (${after.due}::date, ${after.id}::uuid)`),
    ),
    open ? [asc(followUps.dueDate), asc(followUps.id)] : [desc(followUps.dueDate), desc(followUps.id)],
    q.limit + 1,
  );
  const [counts] = await db
    .select({
      overdue: sql<number>`(count(*) filter (where ${DUE.overdue}))::int`,
      today: sql<number>`(count(*) filter (where ${DUE.today}))::int`,
      upcoming: sql<number>`(count(*) filter (where ${DUE.upcoming}))::int`,
    })
    .from(followUps)
    .innerJoin(rfqs, eq(rfqs.id, followUps.rfqId))
    .where(active);
  const page = rows.slice(0, q.limit);
  const last = rows.length > q.limit ? page.at(-1) : undefined;
  return {
    items: page.map(toDto),
    nextCursor: last ? Buffer.from(`${last.dueDate}|${last.id}`).toString("base64url") : null,
    counts: counts!,
  };
}

/** Everything that happened with the customer on this RFQ, plus what is still to do. */
export async function getTimeline(db: Db, organizationId: string, rfqId: string): Promise<TimelineDto> {
  const [rfq] = await db
    .select({ id: rfqs.id })
    .from(rfqs)
    .where(and(eq(rfqs.id, rfqId), eq(rfqs.organizationId, organizationId)));
  if (!rfq) throw new NotFoundError("RFQ");
  const LIMIT = 200;
  const [open, done, notes, emails] = await Promise.all([
    read(db, and(eq(followUps.rfqId, rfqId), isOpen), [asc(followUps.dueDate), asc(followUps.id)], LIMIT),
    read(db, and(eq(followUps.rfqId, rfqId), eq(followUps.status, "done")), [desc(followUps.finishedAt)], LIMIT),
    db
      .select({ id: rfqNotes.id, at: rfqNotes.createdAt, by: memberships.email, kind: rfqNotes.kind, body: rfqNotes.body })
      .from(rfqNotes)
      .leftJoin(memberships, eq(memberships.userId, rfqNotes.createdBy))
      .where(eq(rfqNotes.rfqId, rfqId))
      .orderBy(desc(rfqNotes.createdAt))
      .limit(LIMIT),
    db
      .select({
        id: quoteEmails.id, at: sql<Date>`coalesce(${quoteEmails.sentAt}, ${quoteEmails.createdAt})`.mapWith(quoteEmails.createdAt),
        by: memberships.email, status: quoteEmails.status, to: quoteEmails.to, subject: quoteEmails.subject,
        quoteId: quotes.id, version: quoteVersions.version,
      })
      .from(quoteEmails)
      .innerJoin(quoteVersions, eq(quoteVersions.id, quoteEmails.versionId))
      .innerJoin(quotes, eq(quotes.id, quoteVersions.quoteId))
      .leftJoin(memberships, eq(memberships.userId, quoteEmails.sentBy))
      .where(eq(quotes.rfqId, rfqId))
      .orderBy(desc(quoteEmails.createdAt))
      .limit(LIMIT),
  ]);
  const events: TimelineDto["events"] = [
    ...notes.map((n) => ({ type: "note" as const, ...n, at: n.at.toISOString() })),
    ...emails.map((e) => ({ type: "email" as const, ...e, at: e.at.toISOString() })),
    ...done.map((f) => ({
      type: "follow_up_done" as const, id: f.id, at: f.finishedAt!.toISOString(), by: f.finishedBy, title: f.title, result: f.result,
    })),
  ];
  events.sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id));
  return { followUps: open.map(toDto), events: events.slice(0, LIMIT) };
}

// ---------- Changing ----------

async function checkAssignee(tx: Tx, organizationId: string, actor: Actor, assigneeId: string) {
  if (assigneeId !== actor.id && !can(actor.role, "assignRfqs")) {
    throw new ForbiddenError("Your role can only give follow-ups to yourself");
  }
  await assertCanWork(tx, organizationId, assigneeId);
}

const onFollowUp = (organizationId: string, actorId: string, id: string, rfqId: string) => ({
  organizationId, actorId, entity: "follow_up" as const, entityId: id, rfqId,
});

async function insert(tx: Tx, organizationId: string, actor: Actor, rfqId: string, input: z.infer<typeof FollowUpBody>) {
  const assigneeId = input.assigneeId ?? actor.id;
  await checkAssignee(tx, organizationId, actor, assigneeId);
  const [row] = await tx
    .insert(followUps)
    .values({ organizationId, rfqId, title: input.title, dueDate: input.dueDate, assigneeId, createdBy: actor.id })
    .returning({ id: followUps.id });
  await record(tx, {
    ...onFollowUp(organizationId, actor.id, row!.id, rfqId), action: "follow_up.planned",
    changes: diff({}, { assigneeId, dueDate: input.dueDate }),
  });
  return row!.id;
}

export async function createFollowUp(db: Db, organizationId: string, actor: Actor, rfqId: string, input: z.infer<typeof FollowUpBody>) {
  const id = await db.transaction(async (tx) => {
    await assertOpen(tx, organizationId, rfqId);
    return insert(tx, organizationId, actor, rfqId, input);
  });
  return readOne(db, organizationId, id);
}

/** Locks an open follow-up of an open RFQ. */
async function lockOpen(tx: Tx, organizationId: string, id: string) {
  const [row] = await tx
    .select({ rfqId: followUps.rfqId, status: followUps.status, assigneeId: followUps.assigneeId, title: followUps.title, dueDate: followUps.dueDate })
    .from(followUps)
    .where(and(eq(followUps.id, id), eq(followUps.organizationId, organizationId)))
    .for("update");
  if (!row) throw new NotFoundError("Follow-up");
  if (row.status !== "open") throw new FollowUpFinishedError();
  await assertOpen(tx, organizationId, row.rfqId);
  return row;
}

export async function changeFollowUp(db: Db, organizationId: string, actor: Actor, id: string, input: z.infer<typeof FollowUpChange>) {
  await db.transaction(async (tx) => {
    const row = await lockOpen(tx, organizationId, id);
    if (input.assigneeId !== undefined && input.assigneeId !== row.assigneeId) {
      await checkAssignee(tx, organizationId, actor, input.assigneeId);
    }
    await tx.update(followUps).set(input).where(eq(followUps.id, id));
    const changes = diff(row, input);
    if (changes.length) await record(tx, { ...onFollowUp(organizationId, actor.id, id, row.rfqId), action: "follow_up.changed", changes });
  });
  return readOne(db, organizationId, id);
}

/** Completes it, records who and when, and can plan the next one. All or nothing. */
export async function completeFollowUp(db: Db, organizationId: string, actor: Actor, id: string, input: z.infer<typeof CompleteBody>) {
  await db.transaction(async (tx) => {
    const { rfqId } = await lockOpen(tx, organizationId, id);
    await tx
      .update(followUps)
      .set({ status: "done", result: input.result, finishedAt: new Date(), finishedBy: actor.id })
      .where(eq(followUps.id, id));
    await record(tx, { ...onFollowUp(organizationId, actor.id, id, rfqId), action: "follow_up.completed" });
    if (input.next) await insert(tx, organizationId, actor, rfqId, input.next);
  });
  return readOne(db, organizationId, id);
}

export async function cancelFollowUp(db: Db, organizationId: string, actor: Actor, id: string) {
  await db.transaction(async (tx) => {
    const { rfqId } = await lockOpen(tx, organizationId, id);
    await tx.update(followUps).set({ status: "cancelled", finishedAt: new Date(), finishedBy: actor.id }).where(eq(followUps.id, id));
    await record(tx, { ...onFollowUp(organizationId, actor.id, id, rfqId), action: "follow_up.cancelled" });
  });
  return readOne(db, organizationId, id);
}

/** Allowed on closed RFQs too: customers often explain a decision afterwards. */
export async function addNote(db: Db, organizationId: string, userId: string, rfqId: string, input: z.infer<typeof NoteBody>) {
  const [rfq] = await db
    .select({ id: rfqs.id })
    .from(rfqs)
    .where(and(eq(rfqs.id, rfqId), eq(rfqs.organizationId, organizationId)));
  if (!rfq) throw new NotFoundError("RFQ");
  await db.transaction(async (tx) => {
    await tx.insert(rfqNotes).values({ organizationId, rfqId, ...input, createdBy: userId });
    await record(tx, { organizationId, actorId: userId, action: "note.added", entity: "rfq", entityId: rfqId, rfqId, details: { kind: input.kind } });
  });
  return getTimeline(db, organizationId, rfqId);
}
