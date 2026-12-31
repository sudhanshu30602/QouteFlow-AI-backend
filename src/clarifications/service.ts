import { and, desc, eq, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { z } from "zod";
import { record } from "../audit/record.js";
import type { Db } from "../db/client.js";
import { clarifications, extractionRuns, memberships, organizations, rfqs } from "../db/schema.js";
import { assertOpen } from "../rfqs/pipeline.js";
import { getRfq, NotFoundError } from "../rfqs/service.js";
import { buildLetter, type Clarifier } from "./draft.js";
import type { AnswerBody, ClarificationListDto, DraftDto, SentBody } from "./schemas.js";

export class ClarificationError extends Error {
  constructor(
    public readonly code: "QUESTIONS_CHANGED" | "ALREADY_ANSWERED",
    message: string,
  ) {
    super(message);
    this.name = "ClarificationError";
  }
}

const LIMITS = { apiRetries: 1, callTimeoutMs: 12_000, totalTimeoutMs: 20_000 };

/** Someone may have edited the RFQ since the page was opened. */
function assertStillOpen(asked: string[], open: string[]) {
  if (asked.some((q) => !open.includes(q))) {
    throw new ClarificationError("QUESTIONS_CHANGED", "The open questions changed since you opened this RFQ. Reload the page");
  }
}

/** Suggests a message. Nothing about it is stored except how the AI call went. */
export async function draftClarification(
  db: Db,
  clarifier: Clarifier | undefined,
  organizationId: string,
  rfqId: string,
  asked: string[],
  log: (info: object, message: string) => void,
): Promise<DraftDto> {
  const rfq = await getRfq(db, organizationId, rfqId);
  const notes = [...new Set(asked)];
  assertStillOpen(notes, rfq.missingInfo);
  const [org] = await db
    .select({ name: sql<string>`coalesce(${organizations.legalName}, ${organizations.name})` })
    .from(organizations)
    .where(eq(organizations.id, organizationId));

  let worded: (string | null)[] = notes.map(() => null);
  if (clarifier) {
    const started = Date.now();
    const run = { rfqId, kind: "clarify" as const, ...clarifier.info };
    try {
      const { questions, ...usage } = await clarifier.word(
        { notes, items: rfq.items.map(({ description, quantity, unit }) => ({ description, quantity, unit })) },
        LIMITS,
      );
      worded = questions;
      const usable = questions.some((q) => q !== null);
      await db.insert(extractionRuns).values({
        ...run, ...usage, latencyMs: Date.now() - started,
        status: usable ? "succeeded" : "failed", error: usable ? null : "no usable question in the answer",
      });
    } catch (err) {
      // The person can still write to the customer without the AI.
      log({ rfqId, err: String(err) }, "wording clarification questions failed");
      await db.insert(extractionRuns).values({ ...run, status: "failed", latencyMs: Date.now() - started, error: String(err).slice(0, 1000) });
    }
  }
  const missed = worded.filter((q) => q === null).length;
  return {
    ...buildLetter({
      customer: rfq.customer.contactName ?? rfq.customer.company,
      reference: rfq.rfqReference,
      seller: org!.name,
      questions: notes.map((note, i) => worded[i] ?? note),
    }),
    wording: missed === 0 ? "ai" : missed === notes.length ? "original" : "mixed",
  };
}

const sender = alias(memberships, "sender");
const answerer = alias(memberships, "answerer");

export async function listClarifications(db: Db, organizationId: string, rfqId: string): Promise<ClarificationListDto> {
  const [rfq] = await db.select({ id: rfqs.id }).from(rfqs).where(and(eq(rfqs.id, rfqId), eq(rfqs.organizationId, organizationId)));
  if (!rfq) throw new NotFoundError("RFQ");
  const rows = await db
    .select({ c: clarifications, sentBy: sender.email, answeredBy: answerer.email })
    .from(clarifications)
    .leftJoin(sender, eq(sender.userId, clarifications.sentBy))
    .leftJoin(answerer, eq(answerer.userId, clarifications.answeredBy))
    .where(eq(clarifications.rfqId, rfqId))
    .orderBy(desc(clarifications.createdAt), desc(clarifications.id))
    .limit(200);
  return {
    items: rows.map(({ c, sentBy, answeredBy }) => ({
      id: c.id,
      questions: c.questions,
      subject: c.subject,
      message: c.message,
      sentAt: c.createdAt.toISOString(),
      sentBy,
      answer: c.answer === null ? null : { text: c.answer, resolved: c.resolved, at: c.answeredAt!.toISOString(), by: answeredBy },
    })),
  };
}

export async function recordSent(db: Db, organizationId: string, userId: string, rfqId: string, input: z.infer<typeof SentBody>) {
  await db.transaction(async (tx) => {
    await assertOpen(tx, organizationId, rfqId);
    const [rfq] = await tx.select({ missingInfo: rfqs.missingInfo }).from(rfqs).where(eq(rfqs.id, rfqId));
    const questions = [...new Set(input.questions)];
    assertStillOpen(questions, rfq!.missingInfo);
    await tx.insert(clarifications).values({ ...input, questions, organizationId, rfqId, sentBy: userId });
    await record(tx, {
      organizationId, actorId: userId, action: "clarification.sent", entity: "rfq", entityId: rfqId, rfqId, details: { questions: questions.length },
    });
  });
  return listClarifications(db, organizationId, rfqId);
}

/** Keeps the answer and takes settled questions off the RFQ. Its other details are left for a person to correct. */
export async function recordAnswer(db: Db, organizationId: string, userId: string, rfqId: string, id: string, input: z.infer<typeof AnswerBody>) {
  await db.transaction(async (tx) => {
    // Locks the RFQ, so two answers at once can't both pass the check below.
    await assertOpen(tx, organizationId, rfqId);
    const [asked] = await tx.select().from(clarifications).where(and(eq(clarifications.id, id), eq(clarifications.rfqId, rfqId)));
    if (!asked) throw new NotFoundError("Clarification");
    if (asked.answer !== null) throw new ClarificationError("ALREADY_ANSWERED", "The answer to these questions is already recorded");
    const resolved = asked.questions.filter((q) => input.resolved.includes(q));
    await tx
      .update(clarifications)
      .set({ answer: input.answer, resolved, answeredAt: new Date(), answeredBy: userId })
      .where(eq(clarifications.id, id));
    if (resolved.length) {
      const [rfq] = await tx.select({ missingInfo: rfqs.missingInfo }).from(rfqs).where(eq(rfqs.id, rfqId));
      const left = rfq!.missingInfo.filter((q) => !resolved.includes(q));
      // Also moves updatedAt, so a review form opened earlier can't bring the settled questions back.
      if (left.length < rfq!.missingInfo.length) await tx.update(rfqs).set({ missingInfo: left }).where(eq(rfqs.id, rfqId));
    }
    await record(tx, {
      organizationId, actorId: userId, action: "clarification.answered", entity: "rfq", entityId: rfqId, rfqId,
      details: { questions: asked.questions.length, resolved: resolved.length },
    });
  });
  return listClarifications(db, organizationId, rfqId);
}
