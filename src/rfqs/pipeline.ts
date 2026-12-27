import type { FastifyRequest } from "fastify";
import { and, eq, sql } from "drizzle-orm";
import type { z } from "zod";
import { diff, record } from "../audit/record.js";
import { can, ForbiddenError, type Role } from "../auth/permissions.js";
import type { Db } from "../db/client.js";
import { memberships, quotes, quoteVersions, rfqs } from "../db/schema.js";
import type { OutcomeBody, PlanBody } from "./schemas.js";
import { getRfq, NotFoundError } from "./service.js";

/** Working an RFQ through the pipeline (F08): owner, priority, due date and how it ended. */

export class PipelineError extends Error {
  constructor(
    public readonly statusCode: 409 | 422,
    public readonly code: "RFQ_CLOSED" | "RFQ_OPEN" | "STILL_EXTRACTING" | "NO_ISSUED_QUOTE" | "INVALID_OWNER",
    message: string,
  ) {
    super(message);
    this.name = "PipelineError";
  }
}

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
interface Actor {
  id: string;
  role: Role;
}

const closedError = () => new PipelineError(409, "RFQ_CLOSED", "This RFQ is closed. Reopen it to make changes");

/** updatedAt stays: the review form's conflict check is about the RFQ's fields, not the pipeline. */
const keepUpdatedAt = { updatedAt: sql`${rfqs.updatedAt}` };

async function lockRfq(tx: Tx, organizationId: string, id: string) {
  const [rfq] = await tx
    .select({ status: rfqs.status, ownerId: rfqs.ownerId, priority: rfqs.priority, dueDate: rfqs.dueDate, outcome: rfqs.outcome })
    .from(rfqs)
    .where(and(eq(rfqs.id, id), eq(rfqs.organizationId, organizationId)))
    .for("update");
  if (!rfq) throw new NotFoundError("RFQ");
  return rfq;
}

/** 422 unless this person can be given RFQ work: an active member of the organization whose role allows it. */
export async function assertCanWork(tx: Tx, organizationId: string, userId: string) {
  const [member] = await tx
    .select({ role: memberships.role, deactivatedAt: memberships.deactivatedAt })
    .from(memberships)
    .where(and(eq(memberships.userId, userId), eq(memberships.organizationId, organizationId)));
  if (!member || member.deactivatedAt || !can(member.role, "editRfqs")) {
    throw new PipelineError(422, "INVALID_OWNER", "Choose an active team member who can work on RFQs");
  }
}

/** Locks the RFQ and refuses if it is closed. */
export async function assertOpen(tx: Tx, organizationId: string, id: string) {
  if ((await lockRfq(tx, organizationId, id)).outcome) throw closedError();
}

const onRfq = (organizationId: string, actorId: string, rfqId: string) => ({
  organizationId, actorId, entity: "rfq" as const, entityId: rfqId, rfqId,
});

/** Changes only the fields that are sent. */
export async function planRfq(db: Db, organizationId: string, actor: Actor, id: string, input: z.infer<typeof PlanBody>) {
  await db.transaction(async (tx) => {
    const rfq = await lockRfq(tx, organizationId, id);
    if (rfq.outcome) throw closedError();

    const { ownerId } = input;
    if (ownerId !== undefined && ownerId !== rfq.ownerId) {
      const takes = rfq.ownerId === null && ownerId === actor.id;
      const releases = rfq.ownerId === actor.id && ownerId === null;
      if (!can(actor.role, "assignRfqs") && !takes && !releases) {
        throw new ForbiddenError("Your role can only take unassigned RFQs or release your own");
      }
      if (ownerId !== null) {
        await assertCanWork(tx, organizationId, ownerId);
      }
    }
    await tx.update(rfqs).set({ ...input, ...keepUpdatedAt }).where(eq(rfqs.id, id));
    const changes = diff(rfq, input);
    if (changes.length) await record(tx, { ...onRfq(organizationId, actor.id, id), action: "rfq.planned", changes });
  });
  return getRfq(db, organizationId, id);
}

/** Open → won, lost, cancelled or closed. A closed RFQ must be reopened before it gets another outcome. */
export async function closeRfq(db: Db, organizationId: string, actor: Actor, id: string, input: z.infer<typeof OutcomeBody>) {
  await db.transaction(async (tx) => {
    const rfq = await lockRfq(tx, organizationId, id);
    if (rfq.outcome) throw closedError();
    if (rfq.status === "extracting") {
      throw new PipelineError(409, "STILL_EXTRACTING", "This RFQ is still being read. Try again in a moment");
    }
    if (input.outcome === "won") {
      const [issued] = await tx
        .select({ id: quoteVersions.id })
        .from(quoteVersions)
        .innerJoin(quotes, eq(quotes.id, quoteVersions.quoteId))
        .where(and(eq(quotes.rfqId, id), eq(quoteVersions.status, "issued")))
        .limit(1);
      if (!issued) throw new PipelineError(409, "NO_ISSUED_QUOTE", "Issue a quote before marking this RFQ as won");
    }
    await tx
      .update(rfqs)
      .set({ outcome: input.outcome, outcomeReason: input.reason, closedAt: new Date(), closedBy: actor.id, ...keepUpdatedAt })
      .where(eq(rfqs.id, id));
    // The reason is free text, so it stays on the RFQ.
    await record(tx, { ...onRfq(organizationId, actor.id, id), action: "rfq.closed", details: { outcome: input.outcome } });
  });
  return getRfq(db, organizationId, id);
}

export async function reopenRfq(db: Db, organizationId: string, actor: Actor, id: string) {
  await db.transaction(async (tx) => {
    const rfq = await lockRfq(tx, organizationId, id);
    if (!rfq.outcome) throw new PipelineError(409, "RFQ_OPEN", "This RFQ is already open");
    await tx
      .update(rfqs)
      .set({ outcome: null, outcomeReason: null, closedAt: null, closedBy: null, ...keepUpdatedAt })
      .where(eq(rfqs.id, id));
    await record(tx, { ...onRfq(organizationId, actor.id, id), action: "rfq.reopened", details: { outcome: rfq.outcome } });
  });
  return getRfq(db, organizationId, id);
}

/**
 * Route guard: 409 while the RFQ is closed, so its details, matches and quotes stay as they were.
 * `by` says what the route's :id is. A missing RFQ or quote is left for the handler to report.
 */
export const requireOpenRfq = (db: Db, by: "rfq" | "quote") => async (req: FastifyRequest) => {
  const { id } = req.params as { id: string };
  const [row] =
    by === "rfq"
      ? await db
          .select({ outcome: rfqs.outcome })
          .from(rfqs)
          .where(and(eq(rfqs.id, id), eq(rfqs.organizationId, req.organizationId)))
      : await db
          .select({ outcome: rfqs.outcome })
          .from(quotes)
          .innerJoin(rfqs, eq(rfqs.id, quotes.rfqId))
          .where(and(eq(quotes.id, id), eq(quotes.organizationId, req.organizationId)));
  if (row?.outcome) throw closedError();
};
