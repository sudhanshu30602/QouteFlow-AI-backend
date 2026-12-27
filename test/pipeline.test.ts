import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { memberships, organizations, quotes, quoteVersions, rfqs } from "../src/db/schema.js";
import type { RfqDetailDto, RfqSummaryDto } from "../src/rfqs/schemas.js";
import { createTestApp, DEMO_ORG_ID, fakeExtractor, sampleRfq, TEST_USER_ID } from "./helpers/app.js";
import { signToken } from "./helpers/auth.js";

const REP = "22222222-2222-4222-8222-222222222222";
const VIEWER = "33333333-3333-4333-8333-333333333333";
const GONE = "44444444-4444-4444-8444-444444444444";
const OUTSIDER = "55555555-5555-4555-8555-555555555555";
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

let t: Awaited<ReturnType<typeof createTestApp>>;
beforeEach(async () => {
  t = await createTestApp(
    fakeExtractor((text) => ({
      ...sampleRfq,
      customer: { ...sampleRfq.customer, company: `${text} Ltd` },
      rfqReference: `REF-${text}`,
      lineItems: [{ description: `${text} bolt 100%`, productCode: null, quantity: 1, unit: "pcs", specs: [], targetPrice: null }],
    })),
  );
  const [other] = await t.db.insert(organizations).values({ name: "Other" }).returning();
  await t.db.insert(memberships).values([
    { userId: REP, organizationId: DEMO_ORG_ID, role: "sales_rep", email: "rep@acme.example" },
    { userId: VIEWER, organizationId: DEMO_ORG_ID, role: "viewer" },
    { userId: GONE, organizationId: DEMO_ORG_ID, role: "sales_rep", deactivatedAt: new Date() },
    { userId: OUTSIDER, organizationId: other!.id, role: "owner" },
  ]);
});
afterEach(() => t.close());

const call = async (method: "GET" | "POST" | "PUT", url: string, payload?: object, sub?: string) =>
  t.app.inject({ method, url, payload, headers: sub ? { authorization: `Bearer ${await signToken({ sub })}` } : {} });
const newRfq = async (text = "Acme"): Promise<RfqDetailDto> => (await call("POST", "/v1/rfqs/extract", { text })).json();
const plan = (id: string, body: object, sub?: string) => call("PUT", `/v1/rfqs/${id}/plan`, body, sub);
const close = (id: string, body: object, sub?: string) => call("POST", `/v1/rfqs/${id}/close`, body, sub);
const code = (res: { json: () => { error: { code: string } } }) => res.json().error.code;
const addQuote = async (rfqId: string, status: "draft" | "issued" | "pending_approval") => {
  const [q] = await t.db.insert(quotes).values({ organizationId: DEMO_ORG_ID, rfqId, number: 1, createdBy: TEST_USER_ID }).returning();
  const party = { name: "Acme", address: null, email: null, phone: null };
  await t.db.insert(quoteVersions).values({
    quoteId: q!.id, version: 1, status, currency: "INR", pricingRules: {}, customer: party, createdBy: TEST_USER_ID,
  } as unknown as typeof quoteVersions.$inferInsert);
  return q!.id;
};

describe("owner, priority and due date", () => {
  it("changes only what is sent, and doesn't disturb an open review form", async () => {
    const rfq = await newRfq();
    expect(rfq).toMatchObject({ owner: null, priority: "normal", dueDate: null, overdue: false, outcome: null });

    await plan(rfq.id, { ownerId: REP, dueDate: day(-1) });
    const res = await plan(rfq.id, { priority: "urgent" });
    expect(res.json()).toMatchObject({
      owner: { id: REP, email: "rep@acme.example", active: true },
      priority: "urgent", dueDate: day(-1), overdue: true, updatedAt: rfq.updatedAt,
    });
    expect((await plan(rfq.id, { dueDate: day(0) })).json().overdue).toBe(false);
    expect((await plan(rfq.id, { dueDate: null, ownerId: null })).json()).toMatchObject({ dueDate: null, owner: null, priority: "urgent" });

    for (const bad of [{}, { priority: "asap" }, { dueDate: "2027-02-30" }]) expect((await plan(rfq.id, bad)).statusCode).toBe(400);
  });

  it("only active members who can work on RFQs can own one", async () => {
    const { id } = await newRfq();
    for (const ownerId of [VIEWER, GONE, OUTSIDER]) {
      const res = await plan(id, { ownerId });
      expect(res.statusCode).toBe(422);
      expect(code(res)).toBe("INVALID_OWNER");
    }
    await plan(id, { ownerId: REP });
    await t.db.update(memberships).set({ deactivatedAt: new Date() }).where(eq(memberships.userId, REP));
    expect((await call("GET", `/v1/rfqs/${id}`)).json().owner).toMatchObject({ id: REP, active: false });
  });

  it("reps take unassigned RFQs or release their own; viewers and other organizations can't change anything", async () => {
    const { id } = await newRfq();
    expect((await plan(id, { ownerId: TEST_USER_ID }, REP)).statusCode).toBe(403);
    expect((await plan(id, { ownerId: REP }, REP)).json().owner.id).toBe(REP);
    expect((await plan(id, { ownerId: null }, REP)).json().owner).toBeNull();
    await plan(id, { ownerId: TEST_USER_ID });
    expect((await plan(id, { ownerId: REP }, REP)).statusCode).toBe(403);
    expect((await plan(id, { ownerId: null }, REP)).statusCode).toBe(403);
    expect((await plan(id, { priority: "high" }, REP)).statusCode).toBe(200);

    expect((await plan(id, { priority: "low" }, VIEWER)).statusCode).toBe(403);
    expect((await close(id, { outcome: "lost", reason: "x" }, VIEWER)).statusCode).toBe(403);
    expect((await plan(id, { priority: "low" }, OUTSIDER)).statusCode).toBe(404);
    expect((await close(id, { outcome: "lost", reason: "x" }, OUTSIDER)).statusCode).toBe(404);
    expect((await call("POST", `/v1/rfqs/${id}/reopen`, undefined, OUTSIDER)).statusCode).toBe(404);
  });
});

describe("closing", () => {
  it("needs a reason unless won, an issued quote to be won, and a reopen before it changes again", async () => {
    const { id, updatedAt } = await newRfq();
    for (const outcome of ["lost", "cancelled", "closed"]) expect((await close(id, { outcome, reason: " " })).statusCode).toBe(400);
    expect(code(await close(id, { outcome: "won" }))).toBe("NO_ISSUED_QUOTE");
    const quoteId = await addQuote(id, "draft");
    expect(code(await close(id, { outcome: "won" }))).toBe("NO_ISSUED_QUOTE");
    await t.db.update(quoteVersions).set({ status: "issued" }).where(eq(quoteVersions.quoteId, quoteId));

    const won = await close(id, { outcome: "won" }, REP);
    expect(won.json()).toMatchObject({ updatedAt, outcome: { result: "won", reason: null, closedBy: "rep@acme.example" } });
    expect(code(await close(id, { outcome: "lost", reason: "Price" }))).toBe("RFQ_CLOSED");

    expect((await call("POST", `/v1/rfqs/${id}/reopen`)).json().outcome).toBeNull();
    expect(code(await call("POST", `/v1/rfqs/${id}/reopen`))).toBe("RFQ_OPEN");
    expect((await close(id, { outcome: "lost", reason: " Price " })).json().outcome).toMatchObject({ result: "lost", reason: "Price" });
  });

  it("refuses while extracting; a failed extraction can be cancelled", async () => {
    const { id } = await newRfq();
    await t.db.update(rfqs).set({ status: "extracting" }).where(eq(rfqs.id, id));
    expect(code(await close(id, { outcome: "cancelled", reason: "Spam" }))).toBe("STILL_EXTRACTING");
    await t.db.update(rfqs).set({ status: "extraction_failed" }).where(eq(rfqs.id, id));
    expect((await close(id, { outcome: "cancelled", reason: "Spam" })).statusCode).toBe(200);
  });

  it("freezes details, matches and quotes until reopened, and leaves the approval queue", async () => {
    const rfq = await newRfq();
    const { id, updatedAt } = rfq;
    const quoteId = await addQuote(id, "pending_approval");
    const queue = async () => (await call("GET", "/v1/approvals")).json().items.length;
    expect(await queue()).toBe(1);
    await close(id, { outcome: "lost", reason: "Price" });
    expect(await queue()).toBe(0);

    const { customer, rfqReference, requestedDeliveryDate, deliveryLocation, currency, paymentTerms, notes, missingInfo, items } = rfq;
    const review = { updatedAt, confirm: false, customer, rfqReference, requestedDeliveryDate, deliveryLocation, currency, paymentTerms, notes, missingInfo, items };
    const draft = { updatedAt, validUntil: day(5), deliveryEstimate: null, paymentTerms: null, notes: null, exclusions: null, lines: [], charges: [] };
    const writes: ["POST" | "PUT", string, object?][] = [
      ["PUT", `/v1/rfqs/${id}/plan`, { priority: "low" }],
      ["PUT", `/v1/rfqs/${id}/review`, review],
      ["POST", `/v1/rfqs/${id}/matches`],
      ["PUT", `/v1/rfqs/${id}/matches/${items[0]!.id}`, { productId: null }],
      ["POST", `/v1/rfqs/${id}/quotes`],
      ["PUT", `/v1/quotes/${quoteId}/draft`, draft],
      ["POST", `/v1/quotes/${quoteId}/issue`, { updatedAt }],
      ["POST", `/v1/quotes/${quoteId}/submit`, { updatedAt }],
      ["POST", `/v1/quotes/${quoteId}/decision`, { updatedAt, decision: "approve", comment: null }],
      ["POST", `/v1/quotes/${quoteId}/reopen`, { updatedAt }],
      ["POST", `/v1/quotes/${quoteId}/versions`],
    ];
    for (const [method, url, body] of writes) {
      const res = await call(method, url, body);
      expect([url, res.statusCode, code(res)]).toEqual([url, 409, "RFQ_CLOSED"]);
    }
    await call("POST", `/v1/rfqs/${id}/reopen`);
    expect(await queue()).toBe(1);
    expect((await call("PUT", `/v1/rfqs/${id}/review`, review)).statusCode).toBe(200);
  });
});

describe("list", () => {
  const list = async (query: string, sub?: string) => (await call("GET", `/v1/rfqs?${query}`, undefined, sub)).json();
  const refs = async (query: string, sub?: string) => (await list(query, sub)).items.map((r: RfqSummaryDto) => r.rfqReference?.slice(4));

  it("filters and searches", async () => {
    const [a, b, c] = [await newRfq("Alpha"), await newRfq("Beta"), await newRfq("Gamma")];
    await plan(a.id, { ownerId: REP, priority: "high", dueDate: day(-2) });
    await plan(b.id, { ownerId: TEST_USER_ID, dueDate: day(-2) });
    await close(b.id, { outcome: "lost", reason: "Price" });
    await t.db.update(rfqs).set({ status: "extraction_failed", createdAt: new Date("2026-03-10T23:59:59.999Z") }).where(eq(rfqs.id, c.id));

    expect(await refs("")).toEqual(["Beta", "Alpha", "Gamma"]);
    for (const [query, expected] of [
      ["state=open", ["Alpha", "Gamma"]],
      ["state=closed", ["Beta"]],
      ["outcome=lost", ["Beta"]],
      ["outcome=won", []],
      ["status=extraction_failed", ["Gamma"]],
      ["priority=high", ["Alpha"]],
      [`owner=${REP}`, ["Alpha"]],
      ["owner=me", ["Beta"]],
      ["owner=none", ["Gamma"]],
      ["overdue=true", ["Alpha"]], // Beta is past due too, but closed
      ["overdue=false", ["Beta", "Gamma"]],
      ["receivedFrom=2026-03-10&receivedTo=2026-03-10", ["Gamma"]],
      ["receivedTo=2026-03-09", []],
      ["receivedFrom=2026-03-11", ["Beta", "Alpha"]],
      ["q=ref-alpha", ["Alpha"]],
      ["q=beta%20ltd", ["Beta"]],
      ["q=gamma%20bolt", ["Gamma"]], // one word from the customer, one from an item
      ["q=100%25", ["Beta", "Alpha", "Gamma"]], // % is not a wildcard
      ["q=a%25a", []],
      ["q=bolt&state=open&owner=none", ["Gamma"]],
    ] as const) {
      expect([query, await refs(query)]).toEqual([query, expected]);
    }
    expect(await refs("owner=me", REP)).toEqual(["Alpha"]);
    expect(await refs("", OUTSIDER)).toEqual([]);
    expect((await list("overdue=true")).items[0]).toMatchObject({
      owner: { id: REP, active: true }, priority: "high", dueDate: day(-2), overdue: true, outcome: null,
    });
    for (const bad of ["owner=bob", "state=x", "receivedFrom=2027-02-30", "sort=x"]) {
      expect((await call("GET", `/v1/rfqs?${bad}`)).statusCode).toBe(400);
    }
  });

  it("pages without gaps or repeats, even when RFQs arrive within the same millisecond", async () => {
    const all = [];
    for (const n of ["1", "2", "3", "4", "5"]) all.push(await newRfq(n));
    for (const [i, r] of all.entries()) {
      await t.db.update(rfqs).set({ createdAt: sql`${`2027-01-01T00:00:00.12340${i}Z`}::timestamptz` }).where(eq(rfqs.id, r.id));
    }
    await plan(all[0]!.id, { dueDate: day(3) });
    await plan(all[1]!.id, { dueDate: day(1) });
    await plan(all[2]!.id, { dueDate: day(3) });

    for (const [sort, expected] of [["newest", ["5", "4", "3", "2", "1"]], ["due", ["2", "3", "1", "5", "4"]]] as const) {
      const seen = [];
      let cursor: string | null = "";
      do {
        const page: { items: RfqSummaryDto[]; nextCursor: string | null } = await list(`limit=1&sort=${sort}${cursor && `&cursor=${cursor}`}`);
        seen.push(...page.items.map((r) => r.rfqReference!.slice(4)));
        cursor = page.nextCursor;
      } while (cursor && seen.length < 10);
      expect(seen).toEqual(expected);
    }
    const { nextCursor } = await list("limit=1");
    expect((await call("GET", `/v1/rfqs?sort=due&cursor=${nextCursor}`)).statusCode).toBe(400);
    const forged = Buffer.from(`2027-02-30T00:00:00.000000Z|${all[0]!.id}`).toString("base64url");
    expect((await call("GET", `/v1/rfqs?cursor=${forged}`)).statusCode).toBe(400);
  });
});
