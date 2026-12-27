import { and, asc, desc, eq, gt, isNotNull, isNull, sql, type SQL } from "drizzle-orm";
import type { z } from "zod";
import { diff, record } from "../audit/record.js";
import type { Db } from "../db/client.js";
import { customers, quotes, quoteVersions, rfqs } from "../db/schema.js";
import { formatQuoteNumber } from "../quotes/service.js";
import { NotFoundError } from "../rfqs/service.js";
import type { CustomerDto, CustomerInput, CustomerQuery } from "./schemas.js";
import { customerNameKey } from "./text.js";

export class DuplicateCustomerError extends Error {
  constructor(
    name: string,
    public readonly customerId: string,
  ) {
    super(`A customer named "${name}" already exists`);
    this.name = "DuplicateCustomerError";
  }
}

export class CustomerError extends Error {
  constructor(
    public readonly statusCode: 409,
    public readonly code: "CUSTOMER_ARCHIVED",
    message: string,
  ) {
    super(message);
    this.name = "CustomerError";
  }
}

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** Table-qualified on purpose (see listRfqs): Drizzle would render a bare "id" inside the subquery. */
const rfqCount = sql<number>`(select count(*) from "rfqs" r where r."customer_id" = "customers"."id")::int`;

const columns = {
  id: customers.id,
  name: customers.name,
  nameKey: customers.nameKey,
  contactName: customers.contactName,
  email: customers.email,
  phone: customers.phone,
  address: customers.address,
  taxId: customers.taxId,
  notes: customers.notes,
  archivedAt: customers.archivedAt,
  createdAt: customers.createdAt,
  updatedAt: customers.updatedAt,
  rfqCount,
};

type Row = Omit<typeof customers.$inferSelect, "organizationId" | "createdBy"> & { rfqCount: number };

const toDto = (c: Row): CustomerDto => ({
  id: c.id,
  name: c.name,
  contactName: c.contactName,
  email: c.email,
  phone: c.phone,
  address: c.address,
  taxId: c.taxId,
  notes: c.notes,
  archived: c.archivedAt !== null,
  rfqCount: Number(c.rfqCount),
  createdAt: c.createdAt.toISOString(),
  updatedAt: c.updatedAt.toISOString(),
});

async function findByKey(db: Db | Tx, organizationId: string, nameKey: string) {
  const [row] = await db
    .select({ id: customers.id, name: customers.name })
    .from(customers)
    .where(and(eq(customers.organizationId, organizationId), eq(customers.nameKey, nameKey)));
  return row;
}

async function readCustomer(db: Db | Tx, organizationId: string, id: string): Promise<CustomerDto> {
  const [row] = await db
    .select(columns)
    .from(customers)
    .where(and(eq(customers.organizationId, organizationId), eq(customers.id, id)));
  if (!row) throw new NotFoundError("Customer");
  return toDto(row);
}

/** Inserts a customer; a name that matches an existing one (see customerNameKey) is refused. */
export async function insertCustomer(db: Tx, organizationId: string, userId: string, input: CustomerInput) {
  const nameKey = customerNameKey(input.name);
  const [row] = await db
    .insert(customers)
    .values({ organizationId, ...input, nameKey, createdBy: userId })
    .onConflictDoNothing({ target: [customers.organizationId, customers.nameKey] })
    .returning({ id: customers.id });
  if (!row) {
    const existing = await findByKey(db, organizationId, nameKey);
    throw new DuplicateCustomerError(existing?.name ?? input.name, existing!.id);
  }
  await record(db, { organizationId, actorId: userId, action: "customer.created", entity: "customer", entityId: row.id });
  return row.id;
}

export async function createCustomer(db: Db, organizationId: string, userId: string, input: CustomerInput) {
  const id = await db.transaction((tx) => insertCustomer(tx, organizationId, userId, input));
  return readCustomer(db, organizationId, id);
}

async function lockCustomer(tx: Tx, organizationId: string, id: string) {
  const [row] = await tx
    .select()
    .from(customers)
    .where(and(eq(customers.organizationId, organizationId), eq(customers.id, id)))
    .for("update");
  if (!row) throw new NotFoundError("Customer");
  return row;
}

export async function updateCustomer(db: Db, organizationId: string, userId: string, id: string, input: CustomerInput) {
  const nameKey = customerNameKey(input.name);
  const taken = await findByKey(db, organizationId, nameKey);
  if (taken && taken.id !== id) throw new DuplicateCustomerError(taken.name, taken.id);
  await db.transaction(async (tx) => {
    const before = await lockCustomer(tx, organizationId, id);
    await tx.update(customers).set({ ...input, nameKey }).where(eq(customers.id, id));
    const changes = diff(before, input);
    if (changes.length) await record(tx, { organizationId, actorId: userId, action: "customer.updated", entity: "customer", entityId: id, changes });
  });
  return readCustomer(db, organizationId, id);
}

export async function setArchived(db: Db, organizationId: string, userId: string, id: string, archived: boolean) {
  await db.transaction(async (tx) => {
    const before = await lockCustomer(tx, organizationId, id);
    if (archived === (before.archivedAt !== null)) return;
    await tx.update(customers).set({ archivedAt: archived ? new Date() : null }).where(eq(customers.id, id));
    await record(tx, {
      organizationId, actorId: userId, action: archived ? "customer.archived" : "customer.restored", entity: "customer", entityId: id,
    });
  });
  return readCustomer(db, organizationId, id);
}

export async function getCustomer(db: Db, organizationId: string, id: string) {
  const customer = await readCustomer(db, organizationId, id);
  const rows = await db
    .select({
      id: rfqs.id,
      status: rfqs.status,
      rfqReference: rfqs.rfqReference,
      createdAt: rfqs.createdAt,
      itemCount: sql<number>`(select count(*) from "rfq_items" ri where ri."rfq_id" = "rfqs"."id")::int`,
      quoteId: quotes.id,
      quoteNumber: quotes.number,
      version: quoteVersions.version,
      versionStatus: quoteVersions.status,
      currency: quoteVersions.currency,
      grandTotal: quoteVersions.grandTotal,
    })
    .from(rfqs)
    .leftJoin(quotes, eq(quotes.rfqId, rfqs.id))
    .leftJoin(
      quoteVersions,
      and(
        eq(quoteVersions.quoteId, quotes.id),
        sql`${quoteVersions.version} = (select max(qv.version) from "quote_versions" qv where qv."quote_id" = "quotes"."id")`,
      ),
    )
    .where(and(eq(rfqs.organizationId, organizationId), eq(rfqs.customerId, id)))
    .orderBy(desc(rfqs.createdAt), desc(rfqs.id))
    .limit(100);
  return {
    ...customer,
    rfqs: rows.map((r) => ({
      id: r.id,
      status: r.status,
      rfqReference: r.rfqReference,
      itemCount: Number(r.itemCount),
      createdAt: r.createdAt.toISOString(),
      quote:
        r.quoteId && r.version !== null
          ? {
              id: r.quoteId,
              number: formatQuoteNumber(r.quoteNumber!),
              version: r.version,
              status: r.versionStatus!,
              currency: r.currency!,
              grandTotal: r.grandTotal!,
            }
          : null,
    })),
  };
}

export async function listCustomers(
  db: Db,
  organizationId: string,
  { q, status, limit, after }: z.infer<typeof CustomerQuery>,
) {
  const words = q ? q.toLowerCase().split(/\s+/).filter(Boolean) : [];
  const haystack = sql`lower(concat_ws(' ', ${customers.name}, ${customers.contactName}, ${customers.email}, ${customers.phone}))`;
  const rows = await db
    .select(columns)
    .from(customers)
    .where(
      and(
        eq(customers.organizationId, organizationId),
        status === "active" ? isNull(customers.archivedAt) : status === "archived" ? isNotNull(customers.archivedAt) : undefined,
        after === undefined ? undefined : gt(customers.nameKey, after),
        ...words.map((w): SQL => sql`strpos(${haystack}, ${w}) > 0`),
      ),
    )
    .orderBy(asc(customers.nameKey))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  return { items: page.map(toDto), nextCursor: rows.length > limit ? page.at(-1)!.nameKey : null };
}

/** Links an RFQ to a customer (or unlinks with null). An archived customer can't be newly linked. */
export async function linkRfqCustomer(db: Tx, organizationId: string, userId: string, rfqId: string, customerId: string | null) {
  const [rfq] = await db
    .select({ customerId: rfqs.customerId })
    .from(rfqs)
    .where(and(eq(rfqs.id, rfqId), eq(rfqs.organizationId, organizationId)))
    .for("update");
  if (!rfq) throw new NotFoundError("RFQ");
  if (customerId === rfq.customerId) return;
  if (customerId !== null) {
    const [customer] = await db
      .select({ archivedAt: customers.archivedAt })
      .from(customers)
      .where(and(eq(customers.id, customerId), eq(customers.organizationId, organizationId)));
    if (!customer) throw new NotFoundError("Customer");
    if (customer.archivedAt) {
      throw new CustomerError(409, "CUSTOMER_ARCHIVED", "This customer is archived. Restore it before linking new RFQs");
    }
  }
  // updatedAt stays: the review form's conflict check is about the RFQ's fields, not this link.
  await db.update(rfqs).set({ customerId, updatedAt: sql`${rfqs.updatedAt}` }).where(eq(rfqs.id, rfqId));
  await record(db, {
    organizationId, actorId: userId, action: "rfq.customer_changed", entity: "rfq", entityId: rfqId, rfqId, changes: diff(rfq, { customerId }),
  });
}

/** Creates a customer and links the RFQ to it in one step. */
export async function createAndLink(db: Db, organizationId: string, userId: string, rfqId: string, input: CustomerInput) {
  await db.transaction(async (tx) => {
    const [rfq] = await tx
      .select({ id: rfqs.id })
      .from(rfqs)
      .where(and(eq(rfqs.id, rfqId), eq(rfqs.organizationId, organizationId)));
    if (!rfq) throw new NotFoundError("RFQ");
    const id = await insertCustomer(tx, organizationId, userId, input);
    await linkRfqCustomer(tx, organizationId, userId, rfqId, id);
  });
}
