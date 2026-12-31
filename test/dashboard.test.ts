import { afterEach, beforeEach, expect, it } from "vitest";
import type { DashboardDto } from "../src/dashboard/schemas.js";
import { followUps, memberships, organizations, quotes, quoteVersions, rfqs } from "../src/db/schema.js";
import { createTestApp, DEMO_ORG_ID, TEST_USER_ID } from "./helpers/app.js";
import { signToken } from "./helpers/auth.js";

const VIEWER = "33333333-3333-4333-8333-333333333333";
const OUTSIDER = "55555555-5555-4555-8555-555555555555";
const ago = (n: number) => new Date(Date.now() - n * 86_400_000);
const day = (n: number) => ago(-n).toISOString().slice(0, 10);

let t: Awaited<ReturnType<typeof createTestApp>>;
let otherOrg: string;
beforeEach(async () => {
  t = await createTestApp();
  otherOrg = (await t.db.insert(organizations).values({ name: "Other" }).returning())[0]!.id;
  await t.db.insert(memberships).values([
    { userId: VIEWER, organizationId: DEMO_ORG_ID, role: "viewer" },
    { userId: OUTSIDER, organizationId: otherOrg, role: "owner" },
  ]);
});
afterEach(() => t.close());

const get = async (url: string, sub = TEST_USER_ID) =>
  t.app.inject({ method: "GET", url, headers: { authorization: `Bearer ${await signToken({ sub })}` } });
const dashboard = async (sub?: string): Promise<DashboardDto> => (await get("/v1/dashboard", sub)).json();
const listed = async (query: string) => (await get(`/v1/rfqs?limit=100&${query}`)).json().items.length;

const addRfq = async (change: Partial<typeof rfqs.$inferInsert> = {}) =>
  (await t.db.insert(rfqs).values({ organizationId: DEMO_ORG_ID, sourceText: "x", status: "reviewed", ...change }).returning())[0]!.id;
let number = 0;
/** One quote; each entry is a version, oldest first. */
const addQuote = async (rfqId: string, versions: [status: "draft" | "pending_approval" | "issued", total: number, currency?: string][]) => {
  const [q] = await t.db.insert(quotes).values({ organizationId: DEMO_ORG_ID, rfqId, number: ++number, createdBy: TEST_USER_ID }).returning();
  await t.db.insert(quoteVersions).values(
    versions.map(([status, grandTotal, currency = "INR"], i) => ({
      quoteId: q!.id, version: i + 1, status, currency, grandTotal, pricingRules: {},
      customer: { name: "N", address: null, email: null, phone: null }, createdBy: TEST_USER_ID,
    })),
  );
};

it("is all zeros in an empty workspace", async () => {
  const d = await dashboard(OUTSIDER);
  expect(d.rfqs).toMatchObject({ open: 0, new: 0, unassigned: 0, overdue: 0, dueSoon: 0 });
  expect(d.quotes.map((q) => [q.status, q.count, q.amounts])).toEqual([
    ["draft", 0, []], ["pending_approval", 0, []], ["approved", 0, []], ["issued", 0, []],
  ]);
  expect(d.results).toMatchObject({ won: 0, lost: 0, other: 0, wonAmounts: [] });
});

it("counts open RFQs the way the RFQ list does, and leaves out closed ones", async () => {
  await addRfq({ dueDate: day(-1), ownerId: TEST_USER_ID });
  await addRfq({ dueDate: day(0), ownerId: TEST_USER_ID, status: "extracted" });
  await addRfq({ dueDate: day(3), createdAt: ago(6) });
  await addRfq({ dueDate: day(4), createdAt: ago(7), status: "extraction_failed" });
  await addRfq({ dueDate: day(-1), ownerId: TEST_USER_ID, outcome: "lost", closedAt: new Date() });

  const { rfqs: r, mine } = await dashboard();
  expect(r).toEqual({
    open: 4, new: 3, newSince: day(-6), unassigned: 2, overdue: 1, dueSoon: 2,
    byStatus: { extracting: 0, extraction_failed: 1, extracted: 1, reviewed: 2 },
  });
  expect(mine).toMatchObject({ open: 2, overdue: 1, dueSoon: 1 });
  expect(await listed("state=open")).toBe(r.open);
  expect(await listed(`state=open&receivedFrom=${r.newSince}`)).toBe(r.new);
  expect(await listed("state=open&owner=none")).toBe(r.unassigned);
  expect(await listed("state=open&overdue=true")).toBe(r.overdue);
  expect(await listed("state=open&owner=me")).toBe(mine.open);
});

it("sums the latest version of quotes on open RFQs, per currency", async () => {
  await addQuote(await addRfq(), [["issued", 100], ["draft", 0.1]]);
  await addQuote(await addRfq(), [["draft", 0.2]]);
  await addQuote(await addRfq(), [["draft", 50, "USD"]]);
  await addQuote(await addRfq(), [["pending_approval", 900]]);
  await addQuote(await addRfq({ outcome: "lost", closedAt: new Date() }), [["issued", 999]]);

  const byStatus = Object.fromEntries((await dashboard()).quotes.map((q) => [q.status, q]));
  expect(byStatus.draft).toEqual({
    status: "draft", count: 3, amounts: [{ currency: "INR", count: 2, value: 0.3 }, { currency: "USD", count: 1, value: 50 }],
  });
  expect(byStatus.pending_approval).toMatchObject({ count: 1, amounts: [{ value: 900 }] });
  expect(byStatus.issued).toMatchObject({ count: 0, amounts: [] });
});

it("shows results of the last 30 days; a won quote counts with its last issued version", async () => {
  const closed = (outcome: "won" | "lost" | "cancelled" | "closed", days = 0) => addRfq({ outcome, closedAt: ago(days) });
  await addQuote(await closed("won"), [["issued", 100], ["issued", 80], ["draft", 5]]);
  await addQuote(await closed("won", 29), [["issued", 20.5]]);
  await addQuote(await closed("won", 30), [["issued", 7000]]);
  await closed("lost");
  await closed("cancelled");
  await closed("closed");
  expect((await dashboard()).results).toEqual({
    since: day(-29), won: 2, lost: 1, other: 2, wonAmounts: [{ currency: "INR", count: 2, value: 100.5 }],
  });
});

it("separates your follow-ups from everyone's, and keeps organizations apart", async () => {
  const rfqId = await addRfq({ ownerId: TEST_USER_ID });
  await addQuote(rfqId, [["issued", 10]]);
  await t.db.insert(followUps).values(
    ([[TEST_USER_ID, -1], [TEST_USER_ID, 0], [VIEWER, -2]] as const).map(([assigneeId, due]) => ({
      organizationId: DEMO_ORG_ID, rfqId, title: "Call", dueDate: day(due), assigneeId, createdBy: TEST_USER_ID,
    })),
  );
  const own = await dashboard();
  expect(own.followUps).toEqual({ overdue: 2, today: 1, upcoming: 0 });
  expect(own.mine.followUps).toEqual({ overdue: 1, today: 1, upcoming: 0 });

  const viewer = await dashboard(VIEWER);
  expect(viewer.rfqs).toEqual(own.rfqs);
  expect(viewer.mine).toMatchObject({ open: 0, followUps: { overdue: 1 } });

  const outsider = await dashboard(OUTSIDER);
  expect(outsider).toMatchObject({ rfqs: { open: 0 }, followUps: { overdue: 0 }, mine: { open: 0 } });
  expect(outsider.quotes.every((q) => q.count === 0)).toBe(true);
  expect((await t.rawApp.inject({ method: "GET", url: "/v1/dashboard" })).statusCode).toBe(401);
});
