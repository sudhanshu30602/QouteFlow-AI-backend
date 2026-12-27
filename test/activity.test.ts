import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { record } from "../src/audit/record.js";
import type { ActivityListDto } from "../src/audit/schemas.js";
import { auditEvents, memberships, organizations, rfqs } from "../src/db/schema.js";
import { MailError, type Mailer } from "../src/email/mailer.js";
import { createTestApp, DEMO_ORG_ID, fakeExtractor, sampleRfq, TEST_USER_ID } from "./helpers/app.js";
import { signToken } from "./helpers/auth.js";

const REP = "22222222-2222-4222-8222-222222222222";
const VIEWER = "33333333-3333-4333-8333-333333333333";
const OUTSIDER = "55555555-5555-4555-8555-555555555555";

let t: Awaited<ReturnType<typeof createTestApp>>;
let mailFails = false;
const mailer: Mailer = {
  provider: "fake", mode: "live", from: "a@b.example",
  async send() {
    if (mailFails) throw new MailError("Down", "down");
    return { id: "m1" };
  },
};
async function setup(extractor = fakeExtractor()) {
  mailFails = false;
  t = await createTestApp(extractor, undefined, mailer);
  await t.db.update(memberships).set({ email: "boss@acme.example" }).where(eq(memberships.userId, TEST_USER_ID));
  const [other] = await t.db.insert(organizations).values({ name: "Other" }).returning();
  await t.db.insert(memberships).values([
    { userId: REP, organizationId: DEMO_ORG_ID, role: "sales_rep", email: "rep@acme.example" },
    { userId: VIEWER, organizationId: DEMO_ORG_ID, role: "viewer", email: "viewer@acme.example" },
    { userId: OUTSIDER, organizationId: other!.id, role: "owner" },
  ]);
}
beforeEach(() => setup());
afterEach(() => t.close());

const call = async (method: "GET" | "POST" | "PUT", url: string, payload?: object, sub?: string) =>
  t.app.inject({ method, url, payload, headers: sub ? { authorization: `Bearer ${await signToken({ sub })}` } : {} });
const ok = async (...args: Parameters<typeof call>) => {
  const res = await call(...args);
  if (res.statusCode >= 300) throw new Error(`${args[0]} ${args[1]}: ${res.statusCode} ${res.body}`);
  return res.json();
};
const activity = async (query = ""): Promise<ActivityListDto> => ok("GET", `/v1/activity?${query}`);
const history = async (rfqId: string, query = ""): Promise<ActivityListDto> => ok("GET", `/v1/rfqs/${rfqId}/activity?${query}`);
const actions = (list: ActivityListDto) => list.items.map((e) => e.action).reverse();
const settings = {
  currency: "INR", defaultTaxRate: 18, maxDiscountPercent: 10, quoteValidityDays: 30, approvalThreshold: 1000,
  legalName: "Acme Pvt Ltd", address: "1 Secret Road", email: "s@acme.example", phone: null, taxId: "TAX-SECRET",
};
const review = (rfq: Record<string, unknown> & { items: object[] }, change: object) => {
  const { updatedAt, customer, rfqReference, requestedDeliveryDate, deliveryLocation, currency, paymentTerms, notes, missingInfo, items } = rfq;
  const fields = ["id", "description", "productCode", "quantity", "unit", "specs", "targetPrice"];
  return {
    updatedAt, confirm: true, customer, rfqReference, requestedDeliveryDate, deliveryLocation, currency, paymentTerms, notes, missingInfo,
    items: items.map((i) => Object.fromEntries(Object.entries(i).filter(([k]) => fields.includes(k)))), ...change,
  };
};

it("records an RFQ's whole life in order, with actors and no private values", async () => {
  await ok("PUT", "/v1/settings", settings);
  const rfq = await ok("POST", "/v1/rfqs/extract", { text: "RFQ please" }, REP);
  const url = `/v1/rfqs/${rfq.id}`;
  const input = review(rfq, { customer: { ...rfq.customer, company: "Globex", email: "private@globex.example" }, rfqReference: "G-1" });
  input.items.pop();
  await ok("PUT", `${url}/review`, input, REP);
  await ok("PUT", `${url}/plan`, { ownerId: REP, priority: "high" });
  await ok("PUT", `${url}/plan`, { priority: "high" }); // nothing changed: no event
  await ok("POST", `${url}/customer`, { name: "Globex", contactName: null, email: null, phone: null, address: null, taxId: null, notes: null });
  await ok("POST", "/v1/products/import", { csv: "sku,name,unit,price,currency\nA-1,Bolt,pcs,10,INR\n" });
  await ok("POST", `${url}/matches`, {});
  for (const item of input.items as { id: string }[]) await ok("PUT", `${url}/matches/${item.id}`, { productId: null });
  let quote = await ok("POST", `${url}/quotes`, {});
  const v = quote.current;
  const line = (l: Record<string, unknown>) =>
    Object.fromEntries(["rfqItemId", "productId", "sku", "description", "unit", "quantity", "unitPrice", "discountPercent", "taxRate"].map((k) => [k, l[k]]));
  quote = await ok("PUT", `/v1/quotes/${quote.id}/draft`, {
    updatedAt: v.updatedAt, validUntil: v.validUntil, deliveryEstimate: "5 days", paymentTerms: v.paymentTerms, notes: "PRIVATE NOTE",
    exclusions: null, charges: [], lines: v.lines.map((l: Record<string, unknown>) => ({ ...line(l), unitPrice: 1000 })),
  });
  const at = () => ({ updatedAt: quote.current.updatedAt });
  quote = await ok("POST", `/v1/quotes/${quote.id}/submit`, at(), REP);
  quote = await ok("POST", `/v1/quotes/${quote.id}/decision`, { ...at(), decision: "approve", comment: "PRIVATE COMMENT" });
  quote = await ok("POST", `/v1/quotes/${quote.id}/issue`, at());
  const mail = { version: 1, to: ["buyer@globex.example"], cc: [], subject: "Quote", message: "PRIVATE MESSAGE" };
  mailFails = true;
  const failed = await ok("POST", `/v1/quotes/${quote.id}/emails`, { ...mail, requestId: crypto.randomUUID() });
  mailFails = false;
  await ok("POST", `/v1/quotes/${quote.id}/emails/${failed.id}/retry`, {}, REP);
  const f = await ok("POST", `${url}/follow-ups`, { title: "Call", dueDate: "2027-05-01", assigneeId: REP });
  await ok("PUT", `/v1/follow-ups/${f.id}`, { dueDate: "2027-05-02" });
  await ok("POST", `/v1/follow-ups/${f.id}/complete`, { result: "PRIVATE RESULT" });
  await ok("POST", `${url}/notes`, { kind: "call", body: "PRIVATE BODY" });
  await ok("POST", `/v1/quotes/${quote.id}/versions`, {});
  await ok("POST", `${url}/close`, { outcome: "won", reason: "PRIVATE REASON" });
  await ok("POST", `${url}/reopen`, {});

  const list = await history(rfq.id, "limit=100");
  expect(actions(list)).toEqual([
    "rfq.created", "rfq.extracted", "rfq.confirmed", "rfq.planned", "rfq.customer_changed", "match.suggested",
    ...input.items.map(() => "match.decided"), "quote.created", "quote.draft_saved", "quote.submitted", "quote.approved", "quote.issued",
    "email.failed", "email.sent", "follow_up.planned", "follow_up.changed", "follow_up.completed", "note.added", "quote.version_created",
    "rfq.closed", "rfq.reopened",
  ]);
  expect(list.items.map((e) => e.at)).toEqual(list.items.map((e) => e.at).sort().reverse());
  const get = (action: string) => list.items.find((e) => e.action === action)!;
  expect(get("rfq.created")).toMatchObject({ actor: { id: REP, email: "rep@acme.example" }, details: { source: "text" }, entity: { type: "rfq", label: "Globex · G-1" } });
  expect(get("rfq.extracted").actor).toBeNull();
  expect(get("rfq.confirmed")).toMatchObject({ details: { itemsAdded: 0, itemsRemoved: 1, itemsChanged: 0 } });
  expect(get("rfq.confirmed").changes).toEqual([
    { field: "customerCompany", from: sampleRfq.customer.company, to: "Globex" },
    { field: "customerEmail" },
    { field: "rfqReference", from: sampleRfq.rfqReference, to: "G-1" },
  ]);
  expect(get("rfq.planned").changes).toEqual([{ field: "ownerId", from: null, to: "rep@acme.example" }, { field: "priority", from: "normal", to: "high" }]);
  expect(get("rfq.customer_changed").changes).toEqual([{ field: "customerId", from: null, to: "Globex" }]);
  expect(get("quote.draft_saved").changes).toEqual(expect.arrayContaining([{ field: "notes" }, { field: "grandTotal", from: expect.any(Number), to: quote.current.grandTotal ?? quote.current.totals.grandTotal }]));
  expect(get("quote.approved")).toMatchObject({ entity: { type: "quote", label: "Q-0001" }, details: { version: 1, currency: "INR" } });
  expect(get("email.sent")).toMatchObject({ actor: { id: REP }, details: { version: 1, recipients: 1, attempt: 2 } });
  expect(get("follow_up.changed").changes).toEqual([{ field: "dueDate", from: "2027-05-01", to: "2027-05-02" }]);
  expect(get("rfq.closed").details).toEqual({ outcome: "won" });

  const stored = JSON.stringify(await t.db.select().from(auditEvents));
  for (const secret of ["PRIVATE", "SECRET", "Secret Road", "private@", "buyer@", "s@acme"]) expect(stored).not.toContain(secret);
});

it("records customers, products, settings and the team, skipping saves that change nothing", async () => {
  const body = { name: "Globex", contactName: "Ann", email: null, phone: "123", address: null, taxId: null, notes: null };
  const c = await ok("POST", "/v1/customers", body);
  await ok("PUT", `/v1/customers/${c.id}`, body);
  await ok("PUT", `/v1/customers/${c.id}`, { ...body, name: "Globex Ltd", phone: "456" });
  for (const step of ["archive", "archive", "restore"]) await ok("POST", `/v1/customers/${c.id}/${step}`, {});
  const product = { sku: "A-1", name: "Bolt", description: null, category: null, unit: "pcs", price: 10, currency: "INR", leadTimeDays: null, active: true };
  const p = await ok("POST", "/v1/products", product);
  await ok("PUT", `/v1/products/${p.id}`, product);
  await ok("PUT", `/v1/products/${p.id}`, { ...product, price: 12 });
  await ok("PUT", "/v1/settings", settings);
  await ok("PUT", "/v1/settings", settings);
  const team = await ok("POST", "/v1/team/invitations", { email: "new@acme.example", role: "viewer" });
  await ok("POST", `/v1/team/invitations/${team.invitations[0].id}/revoke`, {});
  await ok("PUT", `/v1/team/members/${REP}`, { role: "sales_manager" });
  await ok("PUT", `/v1/team/members/${REP}`, { role: "sales_manager", deactivated: true });
  await ok("PUT", `/v1/team/members/${REP}`, { deactivated: false });

  const all = await activity();
  expect(actions(all)).toEqual([
    "customer.created", "customer.updated", "customer.archived", "customer.restored", "product.created", "product.updated", "settings.updated",
    "team.invited", "team.invitation_revoked", "team.role_changed", "team.access_off", "team.access_on",
  ]);
  const get = (action: string) => all.items.find((e) => e.action === action)!;
  expect(get("customer.updated").changes).toEqual([{ field: "name", from: "Globex", to: "Globex Ltd" }, { field: "phone" }]);
  expect(get("product.updated")).toMatchObject({ entity: { label: "A-1" }, changes: [{ field: "price", from: 10, to: 12 }] });
  expect(get("settings.updated").changes).toEqual(expect.arrayContaining([{ field: "approvalThreshold", from: null, to: 1000 }, { field: "taxId" }]));
  expect(get("team.invited")).toMatchObject({ entity: { type: "invitation", label: "new@acme.example" }, details: { role: "viewer" } });
  expect(get("team.role_changed")).toMatchObject({ entity: { label: "rep@acme.example" }, changes: [{ field: "role", from: "sales_rep", to: "sales_manager" }] });
});

it("records joining a team and a failed extraction", async () => {
  await t.close();
  await setup(fakeExtractor(() => new Error("AI down")));
  const NEW = "66666666-6666-4666-8666-666666666666";
  const { invitations } = await ok("POST", "/v1/team/invitations", { email: "new@acme.example", role: "sales_rep" });
  const joined = await t.app.inject({
    method: "POST", url: `/v1/invitations/${invitations[0].id}/accept`, payload: {},
    headers: { authorization: `Bearer ${await signToken({ sub: NEW, email: "new@acme.example" })}` },
  });
  expect(joined.statusCode).toBe(201);
  await call("POST", "/v1/rfqs/extract", { text: "x" });
  expect(actions(await activity())).toEqual(["team.invited", "team.joined", "rfq.created", "rfq.extraction_failed"]);
  expect((await activity(`actor=${NEW}`)).items).toMatchObject([{ action: "team.joined", actor: { email: "new@acme.example" }, details: { role: "sales_rep" } }]);
});

describe("reading and protecting events", () => {
  const add = (n: number, entity: "rfq" | "customer" = "customer") =>
    t.db.transaction((tx) =>
      record(tx, ...Array.from({ length: n }, () => ({
        organizationId: DEMO_ORG_ID, actorId: null, action: "customer.created" as const, entity, entityId: crypto.randomUUID(),
      }))),
    );

  it("pages, filters and keeps organizations and roles apart", async () => {
    const [rfq] = await t.db.insert(rfqs).values({ organizationId: DEMO_ORG_ID, sourceText: "x", status: "reviewed" }).returning();
    await add(4);
    await add(1, "rfq");
    const first = await activity("limit=3");
    const second = await activity(`limit=3&before=${first.nextBefore}`);
    expect([first.items.length, second.items.length, second.nextBefore]).toEqual([3, 2, null]);
    expect(new Set([...first.items, ...second.items].map((e) => e.id)).size).toBe(5);
    expect((await activity("entity=rfq")).items).toHaveLength(1);
    expect((await call("GET", "/v1/activity?entity=secret")).statusCode).toBe(400);
    for (const who of [REP, VIEWER]) expect((await call("GET", "/v1/activity", undefined, who)).statusCode).toBe(403);
    expect((await call("GET", `/v1/rfqs/${rfq!.id}/activity`, undefined, VIEWER)).statusCode).toBe(200);
    expect((await call("GET", "/v1/activity", undefined, OUTSIDER)).json().items).toEqual([]);
    expect((await call("GET", `/v1/rfqs/${rfq!.id}/activity`, undefined, OUTSIDER)).statusCode).toBe(404);
  });

  it("can't be changed or deleted, even in the database, and rolls back with its change", async () => {
    await add(1);
    await expect(t.db.update(auditEvents).set({ actorId: REP })).rejects.toThrow();
    await expect(t.db.delete(auditEvents)).rejects.toThrow();
    expect(await t.db.select().from(auditEvents)).toHaveLength(1);
    const failing = t.db.transaction(async (tx) => {
      await record(tx, { organizationId: DEMO_ORG_ID, actorId: null, action: "rfq.updated", entity: "rfq", entityId: REP });
      await tx.execute(sql`select 1/0`);
    });
    await expect(failing).rejects.toThrow();
    expect(await t.db.select().from(auditEvents)).toHaveLength(1);
    // Removing a whole workspace still removes its events.
    const [org] = await t.db.insert(organizations).values({ name: "Gone" }).returning();
    await t.db.transaction((tx) => record(tx, { organizationId: org!.id, actorId: null, action: "team.created", entity: "organization", entityId: org!.id }));
    await t.db.delete(organizations).where(eq(organizations.id, org!.id));
    expect(await t.db.select().from(auditEvents)).toHaveLength(1);
  });
});
