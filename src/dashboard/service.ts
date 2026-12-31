import { and, eq, isNotNull, isNull, sql, type SQL } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { quotes, quoteVersions, rfqs } from "../db/schema.js";
import { listFollowUps } from "../followups/service.js";
import { isOverdue } from "../rfqs/service.js";
import { DUE_SOON_DAYS, NEW_DAYS, RESULT_DAYS, type DashboardDto } from "./schemas.js";

const DAY_MS = 86_400_000;
/** First of the last `days` UTC days, today included. */
const firstDay = (days: number) => new Date(Date.now() - (days - 1) * DAY_MS).toISOString().slice(0, 10);
const startOf = (day: string) => sql`${day}::date::timestamp at time zone 'UTC'`;

const today = sql`(now() at time zone 'UTC')::date`;
const dueSoon = sql`${rfqs.dueDate} between ${today} and ${today} + ${sql.raw(String(DUE_SOON_DAYS))}`;
const countIf = (condition: SQL) => sql<number>`(count(*) filter (where ${condition}))::int`;
const all = sql<number>`count(*)::int`;
/** Summed by Postgres as numeric, so no rounding errors add up. */
const value = sql<number>`sum(${quoteVersions.grandTotal})`.mapWith(Number);

const STATUSES = ["draft", "pending_approval", "approved", "issued"] as const;

export async function getDashboard(db: Db, organizationId: string, userId: string): Promise<DashboardDto> {
  const newSince = firstDay(NEW_DAYS);
  const since = firstDay(RESULT_DAYS);
  const mine = sql`${rfqs.ownerId} = ${userId}`;
  const closedLately = and(eq(rfqs.organizationId, organizationId), isNotNull(rfqs.outcome), sql`${rfqs.closedAt} >= ${startOf(since)}`);
  const followUps = async (assignee?: "me") =>
    (await listFollowUps(db, organizationId, userId, { state: "open", assignee, limit: 1 })).counts;

  const [[open], quoteRows, [closed], wonAmounts, everyones, own] = await Promise.all([
    db
      .select({
        open: all,
        new: countIf(sql`${rfqs.createdAt} >= ${startOf(newSince)}`),
        unassigned: countIf(isNull(rfqs.ownerId)),
        overdue: countIf(isOverdue),
        dueSoon: countIf(dueSoon),
        extracting: countIf(eq(rfqs.status, "extracting")),
        extraction_failed: countIf(eq(rfqs.status, "extraction_failed")),
        extracted: countIf(eq(rfqs.status, "extracted")),
        reviewed: countIf(eq(rfqs.status, "reviewed")),
        myOpen: countIf(mine),
        myOverdue: countIf(sql`${mine} and ${isOverdue}`),
        myDueSoon: countIf(sql`${mine} and ${dueSoon}`),
      })
      .from(rfqs)
      .where(and(eq(rfqs.organizationId, organizationId), isNull(rfqs.outcome))),
    db
      .select({ status: quoteVersions.status, currency: quoteVersions.currency, count: all, value })
      .from(quotes)
      .innerJoin(rfqs, eq(rfqs.id, quotes.rfqId))
      .innerJoin(
        quoteVersions,
        and(
          eq(quoteVersions.quoteId, quotes.id),
          sql`${quoteVersions.version} = (select max(x."version") from "quote_versions" x where x."quote_id" = "quotes"."id")`,
        ),
      )
      .where(and(eq(quotes.organizationId, organizationId), isNull(rfqs.outcome)))
      .groupBy(quoteVersions.status, quoteVersions.currency)
      .orderBy(quoteVersions.currency),
    db
      .select({
        won: countIf(eq(rfqs.outcome, "won")),
        lost: countIf(eq(rfqs.outcome, "lost")),
        other: countIf(sql`${rfqs.outcome} in ('cancelled', 'closed')`),
      })
      .from(rfqs)
      .where(closedLately),
    db
      .select({ currency: quoteVersions.currency, count: all, value })
      .from(rfqs)
      .innerJoin(quotes, eq(quotes.rfqId, rfqs.id))
      .innerJoin(
        quoteVersions,
        and(
          eq(quoteVersions.quoteId, quotes.id),
          sql`${quoteVersions.version} = (select max(x."version") from "quote_versions" x where x."quote_id" = "quotes"."id" and x."status" = 'issued')`,
        ),
      )
      .where(and(closedLately, eq(rfqs.outcome, "won")))
      .groupBy(quoteVersions.currency)
      .orderBy(quoteVersions.currency),
    followUps(),
    followUps("me"),
  ]);

  const { open: total, new: fresh, unassigned, overdue, dueSoon: soon, myOpen, myOverdue, myDueSoon, ...byStatus } = open!;
  return {
    rfqs: { open: total, new: fresh, newSince, unassigned, overdue, dueSoon: soon, byStatus },
    followUps: everyones,
    mine: { open: myOpen, overdue: myOverdue, dueSoon: myDueSoon, followUps: own },
    quotes: STATUSES.map((status) => {
      const amounts = quoteRows.filter((r) => r.status === status).map(({ currency, count, value }) => ({ currency, count, value }));
      return { status, count: amounts.reduce((n, a) => n + a.count, 0), amounts };
    }),
    results: { since, ...closed!, wonAmounts },
  };
}
