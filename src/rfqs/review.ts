import { and, eq, inArray, notInArray } from "drizzle-orm";
import { diff, record } from "../audit/record.js";
import type { Db } from "../db/client.js";
import { itemMatches, rfqItems, rfqs } from "../db/schema.js";
import type { ReviewInput, RfqDetailDto } from "./schemas.js";
import { getRfq, NotFoundError } from "./service.js";

export class ReviewError extends Error {
  constructor(
    public readonly statusCode: 400 | 409 | 422,
    public readonly code: "UNKNOWN_ITEM" | "NOT_REVIEWABLE" | "CONFLICT" | "INCOMPLETE",
    message: string,
    public readonly details?: { path: string; message: string }[],
  ) {
    super(message);
    this.name = "ReviewError";
  }
}

/** What a quote can't be built without. Everything else may stay "not stated". */
export function missingToConfirm(input: Pick<ReviewInput, "customer" | "items">) {
  const missing: { path: string; message: string }[] = [];
  if (!input.customer.company) missing.push({ path: "customer.company", message: "Company is missing" });
  if (!input.items.length) missing.push({ path: "items", message: "Add at least one item" });
  input.items.forEach((item, i) => {
    if (item.quantity === null) missing.push({ path: `items.${i}.quantity`, message: `Item ${i + 1} has no quantity` });
    if (!item.unit) missing.push({ path: `items.${i}.unit`, message: `Item ${i + 1} has no unit` });
  });
  return missing;
}

export async function saveReview(
  db: Db,
  organizationId: string,
  userId: string,
  id: string,
  input: ReviewInput,
): Promise<RfqDetailDto> {
  await db.transaction(async (tx) => {
    const [rfq] = await tx
      .select()
      .from(rfqs)
      .where(and(eq(rfqs.id, id), eq(rfqs.organizationId, organizationId)))
      .for("update");
    if (!rfq) throw new NotFoundError("RFQ");
    if (rfq.status !== "extracted" && rfq.status !== "reviewed") {
      throw new ReviewError(409, "NOT_REVIEWABLE", "This RFQ has no extracted details to review");
    }
    if (rfq.updatedAt.getTime() !== new Date(input.updatedAt).getTime()) {
      throw new ReviewError(409, "CONFLICT", "This RFQ was changed since you opened it");
    }
    if (input.confirm) {
      const missing = missingToConfirm(input);
      if (missing.length) throw new ReviewError(422, "INCOMPLETE", "Some required details are missing", missing);
    }

    const existing = await tx.select().from(rfqItems).where(eq(rfqItems.rfqId, id));
    const known = new Set(existing.map((i) => i.id));
    const kept = input.items.flatMap((i) => i.id ?? []);
    if (new Set(kept).size !== kept.length || kept.some((itemId) => !known.has(itemId))) {
      throw new ReviewError(400, "UNKNOWN_ITEM", "An item is repeated or doesn't belong to this RFQ");
    }

    const header = {
      customerCompany: input.customer.company,
      customerContactName: input.customer.contactName,
      customerEmail: input.customer.email,
      customerPhone: input.customer.phone,
      rfqReference: input.rfqReference,
      requestedDeliveryDate: input.requestedDeliveryDate,
      deliveryLocation: input.deliveryLocation,
      currency: input.currency,
      paymentTerms: input.paymentTerms,
      notes: input.notes,
      missingInfo: input.missingInfo,
    };
    await tx
      .update(rfqs)
      .set({
        status: input.confirm ? "reviewed" : "extracted",
        reviewedAt: input.confirm ? new Date() : null,
        reviewedBy: input.confirm ? userId : null,
        ...header,
      })
      .where(eq(rfqs.id, id));

    // A product was matched to the old wording, so it must be matched again. Quantity and price don't matter.
    const wording = (i: Pick<ReviewInput["items"][number], "description" | "productCode" | "unit" | "specs">) =>
      JSON.stringify([i.description, i.productCode, i.unit, i.specs]);
    const before = new Map(existing.map((i) => [i.id, wording(i)]));
    const reworded = input.items.flatMap((i) => (i.id && before.get(i.id) !== wording(i) ? [i.id] : []));
    if (reworded.length) await tx.delete(itemMatches).where(inArray(itemMatches.rfqItemId, reworded));

    await tx.delete(rfqItems).where(and(eq(rfqItems.rfqId, id), kept.length ? notInArray(rfqItems.id, kept) : undefined));
    for (const [position, { id: itemId, ...values }] of input.items.entries()) {
      if (itemId) await tx.update(rfqItems).set({ position, ...values }).where(eq(rfqItems.id, itemId));
      else await tx.insert(rfqItems).values({ rfqId: id, position, ...values });
    }

    const old = new Map(existing.map((i) => [i.id, i]));
    await record(tx, {
      organizationId,
      actorId: userId,
      action: input.confirm ? "rfq.confirmed" : "rfq.updated",
      entity: "rfq",
      entityId: id,
      rfqId: id,
      changes: diff(rfq, header),
      details: {
        itemsAdded: input.items.length - kept.length,
        itemsRemoved: existing.length - kept.length,
        itemsChanged: input.items.filter(({ id: itemId, ...values }) => itemId && diff(old.get(itemId)!, values).length).length,
      },
    });
  });
  return getRfq(db, organizationId, id);
}
