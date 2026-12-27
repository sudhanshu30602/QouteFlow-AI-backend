import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { memberships, organizations, quoteEmails, quotes, quoteVersions, rfqs } from "../src/db/schema.js";
import type { FollowUpDto, TimelineDto } from "../src/followups/schemas.js";
import { createTestApp, DEMO_ORG_ID, TEST_USER_ID } from "./helpers/app.js";
import { signToken } from "./helpers/auth.js";

const REP = "22222222-2222-4222-8222-222222222222";
const VIEWER = "33333333-3333-4333-8333-333333333333";
const OUTSIDER = "55555555-5555-4555-8555-555555555555";
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

let t: Awaited<ReturnType<typeof createTestApp>>;
let rfqId: string;
beforeEach(async () => {
  t = await createTestApp();
  const [other] = await t.db.insert(organizations).values({ name: "Other" }).returning();
  await t.db.insert(memberships).values([
    { userId: REP, organizationId: DEMO_ORG_ID, role: "sales_rep", email: "rep@acme.example" },
    { userId: VIEWER, organizationId: DEMO_ORG_ID, role: "viewer" },
    { userId: OUTSIDER, organizationId: other!.id, role: "owner" },
  ]);
  rfqId = await newRfq("Northwind");
});
afterEach(() => t.close());

const newRfq = async (company: string) =>
  (await t.db.insert(rfqs).values({ organizationId: DEMO_ORG_ID, sourceText: "x", status: "reviewed", customerCompany: company }).returning())[0]!.id;
const call = async (method: "GET" | "POST" | "PUT", url: string, payload?: object, sub?: string) =>
  t.app.inject({ method, url, payload, headers: sub ? { authorization: `Bearer ${await signToken({ sub })}` } : {} });
const plan = (body: object, sub?: string, rfq = rfqId) => call("POST", `/v1/rfqs/${rfq}/follow-ups`, body, sub);
const add = async (title: string, due: number, change = {}, rfq = rfqId): Promise<FollowUpDto> =>
  (await plan({ title, dueDate: day(due), ...change }, undefined, rfq)).json();
const list = async (query = "", sub?: string) => (await call("GET", `/v1/follow-ups?${query}`, undefined, sub)).json();
const titles = async (query = "", sub?: string) => (await list(query, sub)).items.map((f: FollowUpDto) => f.title);
const timeline = async (): Promise<TimelineDto> => (await call("GET", `/v1/rfqs/${rfqId}/timeline`)).json();
const code = (res: { json: () => { error: { code: string } } }) => res.json().error.code;
const setOutcome = (outcome: "won" | null) => t.db.update(rfqs).set({ outcome, closedAt: outcome && new Date() }).where(eq(rfqs.id, rfqId));

describe("follow-ups", () => {
  it("plans, changes and completes one, recording who and when, with the next step", async () => {
    const f = await add("Call Priya", -1, { assigneeId: REP });
    expect(f).toMatchObject({
      status: "open", overdue: true, finishedAt: null, assignee: { id: REP, email: "rep@acme.example", active: true },
      rfq: { id: rfqId, customer: "Northwind" },
    });
    expect((await call("PUT", `/v1/follow-ups/${f.id}`, { dueDate: day(0) })).json()).toMatchObject({ title: "Call Priya", overdue: false });
    expect((await call("GET", "/v1/rfqs")).json().items[0].nextFollowUp).toBe(day(0));

    const done = await call("POST", `/v1/follow-ups/${f.id}/complete`, { result: "Wants 5% off", next: { title: "Send v2", dueDate: day(2) } }, REP);
    expect(done.json()).toMatchObject({ status: "done", result: "Wants 5% off", finishedBy: "rep@acme.example", finishedAt: expect.any(String) });
    expect(await titles()).toEqual(["Send v2"]);
    expect(await titles("state=done")).toEqual(["Call Priya"]);
    for (const [method, path, body] of [["POST", "/complete", {}], ["POST", "/cancel", undefined], ["PUT", "", { title: "x" }]] as const) {
      expect(code(await call(method, `/v1/follow-ups/${f.id}${path}`, body))).toBe("FOLLOW_UP_FINISHED");
    }
  });

  it("completing is all or nothing", async () => {
    const f = await add("Call", 0);
    const res = await call("POST", `/v1/follow-ups/${f.id}/complete`, { next: { title: "Next", dueDate: day(1), assigneeId: VIEWER } });
    expect(code(res)).toBe("INVALID_OWNER");
    expect(await titles()).toEqual(["Call"]);
  });

  it("lists by due date with counts, filters and pages", async () => {
    const other = await newRfq("Globex");
    await add("today", 0);
    await add("late", -3, { assigneeId: REP });
    await add("later", 5, {}, other);
    await add("late 2", -3);
    const cancelled = await add("cancelled", -9);
    expect((await call("POST", `/v1/follow-ups/${cancelled.id}/cancel`)).json().status).toBe("cancelled");

    const all = await list();
    expect(all.counts).toEqual({ overdue: 2, today: 1, upcoming: 1 });
    expect(all.items.map((f: FollowUpDto) => f.title).slice(2)).toEqual(["today", "later"]);
    expect(await titles("due=today")).toEqual(["today"]);
    expect(await titles("due=upcoming")).toEqual(["later"]);
    expect(await titles("assignee=me", REP)).toEqual(["late"]);
    expect((await list("assignee=me", REP)).counts).toEqual({ overdue: 1, today: 0, upcoming: 0 });
    expect(await titles(`assignee=${REP}&due=overdue`)).toEqual(["late"]);
    expect(await list("", OUTSIDER)).toMatchObject({ items: [], counts: { overdue: 0, today: 0, upcoming: 0 } });

    const seen: string[] = [];
    let cursor = "";
    do {
      const page = await list(`limit=1${cursor && `&cursor=${cursor}`}`);
      seen.push(...page.items.map((f: FollowUpDto) => f.title));
      cursor = page.nextCursor ?? "";
    } while (cursor && seen.length < 9);
    expect(seen).toEqual(all.items.map((f: FollowUpDto) => f.title));
    for (const bad of ["cursor=bogus", "due=never", "assignee=bob"]) expect((await call("GET", `/v1/follow-ups?${bad}`)).statusCode).toBe(400);
  });

  it("closing the RFQ hides and locks them; reopening brings them back", async () => {
    const f = await add("Call", -1);
    await setOutcome("won");
    expect(await list()).toMatchObject({ items: [], counts: { overdue: 0 } });
    expect(code(await plan({ title: "x", dueDate: day(1) }))).toBe("RFQ_CLOSED");
    expect(code(await call("POST", `/v1/follow-ups/${f.id}/complete`, {}))).toBe("RFQ_CLOSED");
    await setOutcome(null);
    expect(await titles()).toEqual(["Call"]);
  });

  it("checks input, roles and the organization", async () => {
    for (const bad of [{ title: " ", dueDate: day(1) }, { title: "x" }, { title: "x", dueDate: "2027-02-30" }]) expect((await plan(bad)).statusCode).toBe(400);
    const ok = { title: "x", dueDate: day(1) };
    expect((await plan(ok, VIEWER)).statusCode).toBe(403);
    expect((await plan(ok, OUTSIDER)).statusCode).toBe(404);
    expect((await plan({ ...ok, assigneeId: TEST_USER_ID }, REP)).statusCode).toBe(403);
    expect((await plan(ok, REP)).json().assignee.id).toBe(REP);
    expect(code(await plan({ ...ok, assigneeId: OUTSIDER }))).toBe("INVALID_OWNER");
    const f = await add("mine", 1);
    expect((await call("PUT", `/v1/follow-ups/${f.id}`, { title: "y" }, OUTSIDER)).statusCode).toBe(404);
    expect((await call("PUT", `/v1/follow-ups/${f.id}`, {})).statusCode).toBe(400);
    expect((await call("GET", `/v1/rfqs/${rfqId}/timeline`, undefined, OUTSIDER)).statusCode).toBe(404);
    expect((await call("POST", `/v1/rfqs/${rfqId}/notes`, { kind: "note", body: "x" }, OUTSIDER)).statusCode).toBe(404);
  });
});

it("the timeline mixes notes, emails and completed follow-ups, newest first", async () => {
  const note = (kind: string, body: string, sub?: string) => call("POST", `/v1/rfqs/${rfqId}/notes`, { kind, body }, sub);
  expect((await note("call", "Asked about delivery", REP)).statusCode).toBe(201);
  expect((await note("gossip", "x")).statusCode).toBe(400);
  expect((await note("note", "x", VIEWER)).statusCode).toBe(403);
  const [q] = await t.db.insert(quotes).values({ organizationId: DEMO_ORG_ID, rfqId, number: 1, createdBy: TEST_USER_ID }).returning();
  const party = { name: "N", address: null, email: null, phone: null };
  const [v] = await t.db.insert(quoteVersions).values({ quoteId: q!.id, version: 1, status: "issued", currency: "INR", pricingRules: {}, customer: party, createdBy: TEST_USER_ID }).returning();
  await t.db.insert(quoteEmails).values({
    organizationId: DEMO_ORG_ID, versionId: v!.id, requestId: crypto.randomUUID(), status: "demo", to: ["p@n.example"], cc: [], subject: "Quotation",
    message: "m", fileName: "q.pdf", pdf: Buffer.from("x"), pdfSha256: "x", provider: "demo", sentBy: TEST_USER_ID,
  });
  const f = await add("Ring back", 1);
  await add("Still open", 3);
  await call("POST", `/v1/follow-ups/${f.id}/complete`, { result: "Agreed" });
  await setOutcome("won");
  await note("message", "Thanks!"); // still possible once closed

  const { followUps, events } = await timeline();
  expect(followUps.map((x) => x.title)).toEqual(["Still open"]);
  expect(events).toMatchObject([
    { type: "note", kind: "message", body: "Thanks!" },
    { type: "follow_up_done", title: "Ring back", result: "Agreed" },
    { type: "email", status: "demo", to: ["p@n.example"], quoteId: q!.id, version: 1 },
    { type: "note", kind: "call", by: "rep@acme.example" },
  ]);
});
