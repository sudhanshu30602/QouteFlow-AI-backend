import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { auditEvents, memberships, notifications, organizations, quotes, quoteVersions, rfqs } from "../src/db/schema.js";
import { createNotifier, deliverEvents, remindDue } from "../src/notifications/deliver.js";
import type { NotificationDto, NotificationListDto } from "../src/notifications/schemas.js";
import { createTestApp, DEMO_ORG_ID, fakeExtractor, fakeMatcher, TEST_USER_ID as OWNER } from "./helpers/app.js";
import { signToken, testVerifier } from "./helpers/auth.js";

const REP = "22222222-2222-4222-8222-222222222222";
const APPROVER = "33333333-3333-4333-8333-333333333333";
const GONE = "44444444-4444-4444-8444-444444444444";
const OUTSIDER = "55555555-5555-4555-8555-555555555555";
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

let t: Awaited<ReturnType<typeof createTestApp>>;
let rfqId: string;
let errors: unknown[];
beforeEach(async () => {
  errors = [];
  t = await createTestApp();
  await t.db.update(memberships).set({ email: "boss@acme.example" }).where(eq(memberships.userId, OWNER));
  const [other] = await t.db.insert(organizations).values({ name: "Other" }).returning();
  await t.db.insert(memberships).values([
    { userId: REP, organizationId: DEMO_ORG_ID, role: "sales_rep", email: "rep@acme.example" },
    { userId: APPROVER, organizationId: DEMO_ORG_ID, role: "approver", email: "approver@acme.example" },
    { userId: GONE, organizationId: DEMO_ORG_ID, role: "approver", deactivatedAt: new Date() },
    { userId: OUTSIDER, organizationId: other!.id, role: "owner" },
  ]);
  rfqId = (await t.db.insert(rfqs).values({ organizationId: DEMO_ORG_ID, sourceText: "x", status: "reviewed", customerCompany: "Northwind", rfqReference: "N-1" }).returning())[0]!.id;
});
afterEach(() => t.close());

const call = async (method: "GET" | "POST" | "PUT", url: string, payload?: object, sub?: string) =>
  t.app.inject({ method, url, payload, headers: sub ? { authorization: `Bearer ${await signToken({ sub })}` } : {} });
const ok = async (...args: Parameters<typeof call>) => {
  const res = await call(...args);
  if (res.statusCode >= 300) throw new Error(`${args[0]} ${args[1]}: ${res.statusCode} ${res.body}`);
  return res.json();
};
const deliver = () => deliverEvents(t.db, (err) => errors.push(err));
const list = (sub?: string, query = ""): Promise<NotificationListDto> => ok("GET", `/v1/notifications?${query}`, undefined, sub);
/** Delivers what is waiting, then lists what `sub` sees. */
const inbox = async (sub?: string) => {
  await deliver();
  await remindDue(t.db);
  return (await list(sub)).items;
};
const kinds = (items: NotificationDto[]) => items.map((n) => n.kind);
const assign = (ownerId: string | null, more = {}, by?: string) => ok("PUT", `/v1/rfqs/${rfqId}/plan`, { ownerId, ...more }, by);
const plan = (title: string, due: number, assigneeId: string) => ok("POST", `/v1/rfqs/${rfqId}/follow-ups`, { title, dueDate: day(due), assigneeId });

describe("from events", () => {
  it("tells people about RFQs and follow-ups someone else gave them, once", async () => {
    await assign(REP);
    const f = await plan("Call Priya", 3, REP);
    await plan("My own", 3, OWNER);
    const items = await inbox(REP);
    expect(items).toMatchObject([
      { kind: "follow_up_assigned", followUp: { id: f.id, title: "Call Priya" }, dueDate: day(3), read: false },
      { kind: "rfq_assigned", actor: { id: OWNER, email: "boss@acme.example" }, rfq: { id: rfqId, customer: "Northwind", reference: "N-1" }, quote: null },
    ]);
    expect(await inbox(REP)).toEqual(items);
    expect(await inbox()).toEqual([]);
    // Taking an RFQ yourself isn't news to you.
    await assign(null);
    await assign(REP, {}, REP);
    expect(await inbox(REP)).toHaveLength(2);
  });

  it("skips what was overtaken before delivery and keeps one unread per subject", async () => {
    await assign(REP);
    await assign(null);
    const f = await plan("Call", 3, REP);
    await ok("POST", `/v1/follow-ups/${f.id}/cancel`);
    expect(await inbox(REP)).toEqual([]);

    await assign(REP);
    const [first] = await inbox(REP);
    await assign(null);
    await assign(REP);
    const again = await inbox(REP);
    expect(kinds(again)).toEqual(["rfq_assigned"]);
    expect(again[0]!.id).toBeGreaterThan(first!.id);
    // One that was read stays as history.
    await ok("PUT", `/v1/notifications/${again[0]!.id}`, { read: true }, REP);
    await assign(null);
    await assign(REP);
    expect((await inbox(REP)).map((n) => n.read)).toEqual([false, true]);
  });

  it("asks everyone who can approve, and tells the submitter the decision", async () => {
    await ok("PUT", "/v1/settings", {
      currency: "INR", defaultTaxRate: 18, maxDiscountPercent: 10, quoteValidityDays: 30, approvalThreshold: 1000,
      legalName: "Acme", address: "1 Road", email: "s@acme.example", phone: null, taxId: null,
    });
    const rfq = await ok("POST", "/v1/rfqs/extract", { text: "RFQ" }, REP);
    const fields = ["id", "description", "productCode", "quantity", "unit", "specs", "targetPrice"];
    const pick = (o: object, keys: string[]) => Object.fromEntries(Object.entries(o).filter(([k]) => keys.includes(k)));
    await ok("PUT", `/v1/rfqs/${rfq.id}/review`, {
      ...pick(rfq, ["updatedAt", "customer", "rfqReference", "requestedDeliveryDate", "deliveryLocation", "currency", "paymentTerms", "notes", "missingInfo"]),
      confirm: true, items: rfq.items.map((i: object) => pick(i, fields)),
    });
    for (const i of rfq.items) await ok("PUT", `/v1/rfqs/${rfq.id}/matches/${i.id}`, { productId: null });
    let q = await ok("POST", `/v1/rfqs/${rfq.id}/quotes`, {}, REP);
    const lineKeys = ["rfqItemId", "productId", "sku", "description", "unit", "quantity", "discountPercent", "taxRate"];
    q = await ok("PUT", `/v1/quotes/${q.id}/draft`, {
      ...pick(q.current, ["updatedAt", "validUntil", "deliveryEstimate", "paymentTerms", "notes", "exclusions"]), charges: [],
      lines: q.current.lines.map((l: object) => ({ ...pick(l, lineKeys), unitPrice: 1000 })),
    });
    const at = () => ({ updatedAt: q.current.updatedAt });

    q = await ok("POST", `/v1/quotes/${q.id}/submit`, at(), REP);
    expect(await inbox(APPROVER)).toMatchObject([
      { kind: "approval_requested", actor: { email: "rep@acme.example" }, quote: { id: q.id, number: "Q-0001", version: 1 }, rfq: { id: rfq.id } },
    ]);
    expect(kinds(await inbox())).toEqual(["approval_requested"]);
    expect(await inbox(REP)).toEqual([]);
    expect(await t.db.select().from(notifications).where(eq(notifications.userId, GONE))).toEqual([]);

    q = await ok("POST", `/v1/quotes/${q.id}/decision`, { ...at(), decision: "request_changes", comment: "PRIVATE" }, APPROVER);
    expect(await inbox(REP)).toMatchObject([{ kind: "approval_decided", decision: "changes_requested", actor: { email: "approver@acme.example" }, quote: { version: 1 } }]);
    // Asked and answered before delivery: only the answer is news.
    q = await ok("POST", `/v1/quotes/${q.id}/submit`, at(), REP);
    q = await ok("POST", `/v1/quotes/${q.id}/decision`, { ...at(), decision: "approve", comment: null });
    expect((await inbox(REP)).map((n) => n.decision)).toEqual(["approved"]);
    expect(await inbox(APPROVER)).toHaveLength(1);
    expect(JSON.stringify(await t.db.select().from(notifications))).not.toContain("PRIVATE");
  });

  it("a failure leaves the change in place, doesn't block other events, and is retried", async () => {
    await t.db.execute(sql`create function boom() returns trigger language plpgsql as $$ begin if new.kind = 'rfq_assigned' then raise 'boom'; end if; return new; end $$`);
    await t.db.execute(sql`create trigger boom before insert on notifications for each row execute function boom()`);
    await assign(REP);
    await plan("Call", 3, REP);
    expect(kinds(await inbox(REP))).toEqual(["follow_up_assigned"]);
    expect(errors).toHaveLength(1);
    expect((await t.db.select().from(rfqs))[0]!.ownerId).toBe(REP);
    await t.db.execute(sql`drop trigger boom on notifications`);
    expect(kinds(await inbox(REP)).sort()).toEqual(["follow_up_assigned", "rfq_assigned"]);
  });

  it("two servers at once create it once, and a week-old event is not news", async () => {
    await assign(REP);
    await Promise.all([deliver(), deliver(), remindDue(t.db)]);
    expect((await list(REP)).items).toHaveLength(1);
    await t.db.insert(auditEvents).values({
      organizationId: DEMO_ORG_ID, actorId: OWNER, action: "rfq.planned", entity: "rfq", entityId: rfqId, rfqId,
      changes: [{ field: "ownerId", from: null, to: REP }], createdAt: new Date(Date.now() - 8 * 86_400_000),
    });
    const before = await list(REP);
    await deliver();
    expect(await list(REP)).toEqual(before);
    expect(errors).toEqual([]);
  });

  it("runs by itself after a successful write", async () => {
    const notifier = createNotifier(t.db, (err) => errors.push(err));
    let runs: Promise<void>[] = [];
    const app = await buildApp({ db: t.db, extractor: fakeExtractor(), matcher: fakeMatcher(), verifyToken: testVerifier, onChange: () => void runs.push(notifier.kick()) });
    const send = async (method: "GET" | "PUT", url: string, payload?: object) =>
      app.inject({ method, url, payload, headers: { authorization: `Bearer ${await signToken({ sub: OWNER })}` } });
    await send("PUT", `/v1/rfqs/${rfqId}/plan`, { ownerId: REP });
    await expect.poll(() => runs.length).toBe(1);
    await Promise.all(runs);
    expect(kinds((await list(REP)).items)).toEqual(["rfq_assigned"]);
    runs = [];
    await send("GET", "/v1/rfqs");
    await send("PUT", `/v1/rfqs/${rfqId}/plan`, { ownerId: "nope" });
    await send("PUT", "/v1/notifications/preferences", { muted: [] });
    expect(runs).toEqual([]);
    await app.close();
  });
});

describe("date reminders", () => {
  it("reminds once per date about late follow-ups and RFQs due by tomorrow", async () => {
    await assign(REP, { dueDate: day(1) }, REP);
    const late = await plan("Late", -2, REP);
    await plan("Today", 0, REP);
    const reminders = async () => (await inbox(REP)).filter((n) => n.actor === null);
    expect((await reminders()).sort((a, b) => a.kind.localeCompare(b.kind))).toMatchObject([
      { kind: "follow_up_overdue", followUp: { title: "Late" }, dueDate: day(-2) },
      { kind: "rfq_due", rfq: { id: rfqId }, dueDate: day(1) },
    ]);
    expect(await reminders()).toHaveLength(2);
    // A new date that has also passed: one new reminder instead of the unread old one.
    await ok("PUT", `/v1/follow-ups/${late.id}`, { dueDate: day(-1) });
    expect((await reminders()).filter((n) => n.kind === "follow_up_overdue").map((n) => n.dueDate)).toEqual([day(-1)]);
  });

  it("stays quiet when the RFQ is far off, closed, unassigned or already quoted", async () => {
    await assign(REP, { dueDate: day(2) }, REP);
    expect(await inbox(REP)).toEqual([]);
    await t.db.update(rfqs).set({ dueDate: day(-1), ownerId: null });
    expect(await inbox(REP)).toEqual([]);
    await plan("Late", -2, REP);
    await t.db.update(rfqs).set({ ownerId: REP, outcome: "lost", closedAt: new Date() });
    expect(kinds(await inbox(REP))).toEqual(["follow_up_assigned"]);
    await t.db.update(rfqs).set({ outcome: null, closedAt: null });
    const [q] = await t.db.insert(quotes).values({ organizationId: DEMO_ORG_ID, rfqId, number: 1, createdBy: REP }).returning();
    await t.db.insert(quoteVersions).values({ quoteId: q!.id, version: 1, status: "issued", currency: "INR", pricingRules: {}, customer: { name: "N", address: null, email: null, phone: null }, createdBy: REP });
    expect(kinds(await inbox(REP))).toEqual(["follow_up_overdue", "follow_up_assigned"]);
  });
});

describe("reading", () => {
  it("keeps everyone to their own, and counts, pages and marks them", async () => {
    await assign(REP);
    for (const title of ["a", "b", "c"]) await plan(title, 3, REP);
    await deliver();
    const first = await list(REP, "limit=3");
    const second = await list(REP, `limit=3&before=${first.nextBefore}`);
    expect([first.items.length, first.unread, second.items.length, second.nextBefore]).toEqual([3, 4, 1, null]);

    const [newest, next] = first.items;
    for (const who of [undefined, APPROVER, OUTSIDER]) {
      expect((await list(who)).items).toEqual([]);
      expect((await call("PUT", `/v1/notifications/${newest!.id}`, { read: true }, who)).statusCode).toBe(404);
      expect(await ok("POST", "/v1/notifications/read-all", { upTo: newest!.id }, who)).toEqual({ unread: 0 });
    }
    expect(await ok("GET", "/v1/notifications/unread-count", undefined, REP)).toEqual({ unread: 4 });
    expect(await ok("PUT", `/v1/notifications/${newest!.id}`, { read: true }, REP)).toEqual({ unread: 3 });
    expect((await list(REP, "unread=true")).items.map((n) => n.id)).not.toContain(newest!.id);
    expect(await ok("PUT", `/v1/notifications/${newest!.id}`, { read: false }, REP)).toEqual({ unread: 4 });
    // Whatever arrived after the newest one on screen stays unread.
    expect(await ok("POST", "/v1/notifications/read-all", { upTo: next!.id }, REP)).toEqual({ unread: 1 });
    expect((await call("PUT", "/v1/notifications/abc", { read: true }, REP)).statusCode).toBe(400);
  });

  it("respects kinds a person turned off", async () => {
    expect(await ok("GET", "/v1/notifications/preferences", undefined, REP)).toEqual({ muted: [] });
    expect(await ok("PUT", "/v1/notifications/preferences", { muted: ["rfq_assigned", "follow_up_overdue", "rfq_assigned"] }, REP)).toEqual({
      muted: ["rfq_assigned", "follow_up_overdue"],
    });
    expect((await call("PUT", "/v1/notifications/preferences", { muted: ["spam"] }, REP)).statusCode).toBe(400);
    expect(await ok("GET", "/v1/notifications/preferences")).toEqual({ muted: [] });
    await assign(REP);
    await plan("Late", -1, REP);
    expect(kinds(await inbox(REP))).toEqual(["follow_up_assigned"]);
  });
});
