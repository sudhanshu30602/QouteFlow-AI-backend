import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { organizations, rfqs } from "../src/db/schema.js";
import type { RfqDetailDto } from "../src/rfqs/schemas.js";
import { createTestApp, TEST_USER_ID } from "./helpers/app.js";

let t: Awaited<ReturnType<typeof createTestApp>>;
let rfq: RfqDetailDto;
beforeEach(async () => {
  t = await createTestApp();
  rfq = (await t.app.inject({ method: "POST", url: "/v1/rfqs/extract", payload: { text: "rfq" } })).json();
});
afterEach(() => t.close());

/** The body the review form sends when nothing was changed. */
const bodyOf = (r: RfqDetailDto) => ({
  updatedAt: r.updatedAt,
  confirm: false,
  customer: r.customer,
  rfqReference: r.rfqReference,
  requestedDeliveryDate: r.requestedDeliveryDate,
  deliveryLocation: r.deliveryLocation,
  currency: r.currency,
  paymentTerms: r.paymentTerms,
  notes: r.notes,
  missingInfo: r.missingInfo,
  items: r.items.map(({ id, description, productCode, quantity, unit, specs, targetPrice }) => ({
    id, description, productCode, quantity, unit, specs, targetPrice,
  })),
});
const save = (payload: object, id = rfq.id) => t.app.inject({ method: "PUT", url: `/v1/rfqs/${id}/review`, payload });

describe("PUT /v1/rfqs/:id/review", () => {
  it("shows no edits on a fresh or unchanged RFQ", async () => {
    const saved: RfqDetailDto = (await save(bodyOf(rfq))).json();
    for (const r of [rfq, saved]) {
      expect(r.extracted).toMatchObject({ customer: r.customer, currency: r.currency, notes: r.notes });
      r.items.forEach((item) => expect(item).toMatchObject(r.extracted!.items[item.extractedIndex!]!));
    }
    expect(saved.status).toBe("extracted");
  });

  it("edits, adds, removes and reorders items, keeping what the AI read", async () => {
    const body = bodyOf(rfq);
    const [a, , c, d] = body.items;
    const added = { description: "Washers", productCode: " ", quantity: 1.5, unit: "kg", specs: ["zinc"], targetPrice: null };
    const res = await save({
      ...body,
      customer: { ...body.customer, company: " New Name ", email: "" },
      items: [d, { ...a, quantity: 2500 }, c, added],
    });

    expect(res.statusCode).toBe(200);
    const saved: RfqDetailDto = res.json();
    expect(saved.customer).toMatchObject({ company: "New Name", email: null });
    expect(saved.extracted!.customer).toEqual(rfq.customer);
    expect(saved.items.map((i) => [i.position, i.extractedIndex])).toEqual([[0, 3], [1, 0], [2, 2], [3, null]]);
    expect(saved.items[1]).toMatchObject({ id: a!.id, quantity: 2500 });
    expect(saved.extracted!.items[0]!.quantity).toBe(2000);
    expect(saved.extracted!.items).toHaveLength(4);
    expect(saved.items[3]).toMatchObject({ description: "Washers", productCode: null, quantity: 1.5 });
  });

  it("confirms, records who did it, and reopens when saved as a draft", async () => {
    const confirmed: RfqDetailDto = (await save({ ...bodyOf(rfq), confirm: true, missingInfo: [] })).json();
    expect(confirmed).toMatchObject({ status: "reviewed", missingInfo: [], reviewedAt: expect.any(String) });
    const [row] = await t.db.select().from(rfqs).where(eq(rfqs.id, rfq.id));
    expect(row!.reviewedBy).toBe(TEST_USER_ID);

    const reopened: RfqDetailDto = (await save(bodyOf(confirmed))).json();
    expect(reopened).toMatchObject({ status: "extracted", reviewedAt: null });
  });

  it("won't confirm while required details are missing, but saves a draft", async () => {
    const body = bodyOf(rfq);
    const items = [{ ...body.items[0], quantity: null, unit: "  " }];
    const incomplete = { ...body, customer: { ...body.customer, company: "" }, items };
    const res = await save({ ...incomplete, confirm: true });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("INCOMPLETE");
    expect(res.json().error.details.map((d: { path: string }) => d.path)).toEqual([
      "customer.company", "items.0.quantity", "items.0.unit",
    ]);
    expect((await t.app.inject({ method: "GET", url: `/v1/rfqs/${rfq.id}` })).json()).toEqual(rfq);

    expect((await save({ ...body, items: [], confirm: true })).statusCode).toBe(422);
    expect((await save(incomplete)).statusCode).toBe(200);
  });

  it("rejects a save based on an outdated version", async () => {
    await new Promise((r) => setTimeout(r, 5));
    expect((await save(bodyOf(rfq))).statusCode).toBe(200);
    const res = await save({ ...bodyOf(rfq), notes: "stale" });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe("CONFLICT");
  });

  it.each([
    ["currency", { currency: "Rs" }, /3-letter/],
    ["date", { requestedDeliveryDate: "2027-02-30" }, /valid date/],
    ["email", { customer: { company: "A", contactName: null, email: "nope", phone: null } }, /Email/],
    ["quantity", { items: [{ description: "x", productCode: null, quantity: 0.0001, unit: "kg", specs: [], targetPrice: null }] }, /decimals/],
    ["description", { items: [{ description: " ", productCode: null, quantity: 1, unit: "kg", specs: [], targetPrice: null }] }, /description/],
  ])("rejects an invalid %s with a readable message", async (_name, change, message) => {
    const res = await save({ ...bodyOf(rfq), ...change });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.details[0].message).toMatch(message);
  });

  it("rejects items of another RFQ and repeated items", async () => {
    const other: RfqDetailDto = (
      await t.app.inject({ method: "POST", url: "/v1/rfqs/extract", payload: { text: "other" } })
    ).json();
    const body = bodyOf(rfq);
    for (const items of [[bodyOf(other).items[0]], [body.items[0], body.items[0]]]) {
      expect((await save({ ...body, items })).json().error.code).toBe("UNKNOWN_ITEM");
    }
  });

  it("refuses unknown, foreign and failed RFQs", async () => {
    expect((await save(bodyOf(rfq), randomUUID())).statusCode).toBe(404);
    const [org] = await t.db.insert(organizations).values({ name: "Other Co" }).returning();
    await t.db.update(rfqs).set({ status: "extraction_failed" }).where(eq(rfqs.id, rfq.id));
    expect((await save(bodyOf(rfq))).json().error.code).toBe("NOT_REVIEWABLE");
    await t.db.update(rfqs).set({ organizationId: org!.id }).where(eq(rfqs.id, rfq.id));
    expect((await save(bodyOf(rfq))).statusCode).toBe(404);
  });
});
