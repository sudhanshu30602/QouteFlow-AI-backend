import { and, desc, eq, inArray, lt } from "drizzle-orm";
import type { z } from "zod";
import type { Db } from "../db/client.js";
import { auditEvents, customers, followUps, invitations, memberships, organizations, products, quotes, rfqs } from "../db/schema.js";
import { formatQuoteNumber } from "../quotes/service.js";
import { NotFoundError } from "../rfqs/service.js";
import type { Change, Entity } from "./record.js";
import type { ActivityListDto, ActivityQuery } from "./schemas.js";

type Row = typeof auditEvents.$inferSelect;

/** Changes whose values are ids of people or customers. */
const PEOPLE = new Set(["ownerId", "assigneeId"]);
const ID_FIELDS: Record<string, Entity> = { ownerId: "member", assigneeId: "member", customerId: "customer" };

/** Current names for everything a page of events mentions. Names are looked up, not stored, so corrections show everywhere. */
async function readLabels(db: Db, organizationId: string, rows: Row[]) {
  const ids = new Map<Entity, Set<string>>();
  const want = (type: Entity, id: unknown) => {
    if (typeof id === "string") ids.set(type, (ids.get(type) ?? new Set()).add(id));
  };
  for (const r of rows) {
    want(r.entity, r.entityId);
    want("member", r.actorId);
    for (const c of r.changes) {
      const type = ID_FIELDS[c.field];
      if (type) [c.from, c.to].forEach((id) => want(type, id));
    }
  }
  const labels = new Map<string, string | null>();
  const load = async (type: Entity, read: (ids: string[]) => Promise<{ id: string; label: string | null }[]>) => {
    const wanted = [...(ids.get(type) ?? [])];
    if (wanted.length) for (const { id, label } of await read(wanted)) labels.set(id, label);
  };
  const org = organizationId;
  await Promise.all([
    load("rfq", async (x) =>
      (await db.select({ id: rfqs.id, company: rfqs.customerCompany, ref: rfqs.rfqReference }).from(rfqs).where(and(eq(rfqs.organizationId, org), inArray(rfqs.id, x))))
        .map((r) => ({ id: r.id, label: [r.company, r.ref].filter(Boolean).join(" · ") || null }))),
    load("quote", async (x) =>
      (await db.select({ id: quotes.id, number: quotes.number }).from(quotes).where(and(eq(quotes.organizationId, org), inArray(quotes.id, x))))
        .map((q) => ({ id: q.id, label: formatQuoteNumber(q.number) }))),
    load("follow_up", (x) => db.select({ id: followUps.id, label: followUps.title }).from(followUps).where(and(eq(followUps.organizationId, org), inArray(followUps.id, x)))),
    load("customer", (x) => db.select({ id: customers.id, label: customers.name }).from(customers).where(and(eq(customers.organizationId, org), inArray(customers.id, x)))),
    load("product", (x) => db.select({ id: products.id, label: products.sku }).from(products).where(and(eq(products.organizationId, org), inArray(products.id, x)))),
    load("organization", (x) => db.select({ id: organizations.id, label: organizations.name }).from(organizations).where(and(eq(organizations.id, org), inArray(organizations.id, x)))),
    load("member", (x) => db.select({ id: memberships.userId, label: memberships.email }).from(memberships).where(and(eq(memberships.organizationId, org), inArray(memberships.userId, x)))),
    load("invitation", (x) => db.select({ id: invitations.id, label: invitations.email }).from(invitations).where(and(eq(invitations.organizationId, org), inArray(invitations.id, x)))),
  ]);
  return labels;
}

async function readPage(
  db: Db,
  organizationId: string,
  q: z.infer<typeof ActivityQuery>,
  rfqId?: string,
): Promise<ActivityListDto> {
  const rows = await db
    .select()
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.organizationId, organizationId),
        rfqId ? eq(auditEvents.rfqId, rfqId) : undefined,
        q.entity ? eq(auditEvents.entity, q.entity) : undefined,
        q.actor ? eq(auditEvents.actorId, q.actor) : undefined,
        q.before ? lt(auditEvents.id, q.before) : undefined,
      ),
    )
    .orderBy(desc(auditEvents.id))
    .limit(q.limit + 1);
  const page = rows.slice(0, q.limit);
  const labels = await readLabels(db, organizationId, page);
  const named = (c: Change): Change => {
    if (!ID_FIELDS[c.field] || c.to === undefined) return c;
    const name = (id: Change["to"]) =>
      typeof id === "string" ? (labels.get(id) ?? (PEOPLE.has(c.field) ? "Unknown person" : "Unknown customer")) : null;
    return { field: c.field, from: name(c.from), to: name(c.to) };
  };
  return {
    items: page.map((r) => ({
      id: r.id,
      at: r.createdAt.toISOString(),
      actor: r.actorId ? { id: r.actorId, email: labels.get(r.actorId) ?? null } : null,
      action: r.action,
      entity: { type: r.entity, id: r.entityId, label: labels.get(r.entityId) ?? null },
      rfqId: r.rfqId,
      changes: r.changes.map(named),
      details: r.details,
    })),
    nextBefore: rows.length > q.limit ? page.at(-1)!.id : null,
  };
}

/** Everything in the workspace, including team and settings. Who may call this is checked by the route (viewActivity). */
export const listActivity = (db: Db, organizationId: string, q: z.infer<typeof ActivityQuery>) => readPage(db, organizationId, q);

/** One RFQ's history, for anyone who can see the RFQ. */
export async function rfqActivity(db: Db, organizationId: string, rfqId: string, q: { limit: number; before?: number }) {
  const [rfq] = await db.select({ id: rfqs.id }).from(rfqs).where(and(eq(rfqs.id, rfqId), eq(rfqs.organizationId, organizationId)));
  if (!rfq) throw new NotFoundError("RFQ");
  return readPage(db, organizationId, q, rfqId);
}
