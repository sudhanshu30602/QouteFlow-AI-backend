import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import type { Clarifier, ClarifyInput } from "../src/clarifications/draft.js";
import type { ClarificationListDto } from "../src/clarifications/schemas.js";
import { extractionRuns, memberships, organizations, rfqs } from "../src/db/schema.js";
import { createTestApp, DEMO_ORG_ID } from "./helpers/app.js";
import { signToken } from "./helpers/auth.js";

const VIEWER = "33333333-3333-4333-8333-333333333333";
const OUTSIDER = "55555555-5555-4555-8555-555555555555";
const OPEN = ["Thread pitch not stated", "Delivery city?", "Finish"];

const fakeClarifier = (answer: (input: ClarifyInput) => (string | null)[] | Error): Clarifier & { calls: ClarifyInput[] } => {
  const calls: ClarifyInput[] = [];
  return {
    calls,
    info: { model: "fake", promptVersion: "v1", thinking: "low" },
    async word(input) {
      calls.push(input);
      const questions = answer(input);
      if (questions instanceof Error) throw questions;
      return { questions, modelVersion: "fake-1", inputTokens: 100, outputTokens: 20, thinkingTokens: 5, attempts: 1 };
    },
  };
};

let t: Awaited<ReturnType<typeof createTestApp>>;
let rfqId: string;
const start = async (clarifier?: Clarifier) => {
  t = await createTestApp(undefined, undefined, undefined, clarifier);
  const [other] = await t.db.insert(organizations).values({ name: "Other" }).returning();
  await t.db.insert(memberships).values([
    { userId: VIEWER, organizationId: DEMO_ORG_ID, role: "viewer" },
    { userId: OUTSIDER, organizationId: other!.id, role: "owner" },
  ]);
  const [rfq] = await t.db
    .insert(rfqs)
    .values({ organizationId: DEMO_ORG_ID, sourceText: "x", status: "extracted", customerContactName: "Priya", customerEmail: "p@n.example", rfqReference: "RFQ-7", missingInfo: OPEN })
    .returning();
  rfqId = rfq!.id;
};
afterEach(() => t?.close());

const call = async (method: "GET" | "POST", path = "", payload?: object, sub?: string) =>
  t.app.inject({ method, url: `/v1/rfqs/${rfqId}${path}`, payload, headers: sub ? { authorization: `Bearer ${await signToken({ sub })}` } : {} });
const draft = (questions = OPEN, sub?: string) => call("POST", "/clarifications/draft", { questions }, sub);
const sent = (questions = OPEN, sub?: string) => call("POST", "/clarifications", { questions, subject: "Questions", message: "Hi" }, sub);
const answer = (id: string, body: object, sub?: string) => call("POST", `/clarifications/${id}/answer`, body, sub);
const code = (res: { json: () => { error: { code: string } } }) => res.json().error.code;

describe("drafts", () => {
  it("puts the AI's wording in our letter, saves only the run, and never sends contact details to the AI", async () => {
    const ai = fakeClarifier(() => ["Which pitch?", "Which city?"]);
    await start(ai);
    const res = (await draft(OPEN.slice(0, 2))).json();
    expect(res).toMatchObject({ wording: "ai", subject: "Questions about your enquiry RFQ-7" });
    expect(res.message).toMatch(/^Dear Priya,[\s\S]*\n1\. Which pitch\?\n2\. Which city\?\n\nKind regards,\n/);
    expect(JSON.stringify(ai.calls)).not.toMatch(/Priya|p@n/);

    expect((await call("GET", "/clarifications")).json().items).toEqual([]);
    expect(await t.db.select().from(extractionRuns)).toMatchObject([{ kind: "clarify", status: "succeeded", inputTokens: 100 }]);
    expect((await call("GET")).json().latestExtraction).toBeNull();
    const usage = (await t.app.inject({ method: "GET", url: "/v1/ai-usage" })).json();
    expect(usage).toMatchObject({ clarification: { runs: 1, failed: 0 }, extraction: { runs: 0 }, tokens: { input: 100, output: 25 } });
  });

  it("falls back to the original questions, never dropping one", async () => {
    await start(fakeClarifier(() => ["Which pitch?", null, "Which finish?"]));
    const mixed = (await draft()).json();
    expect(mixed.wording).toBe("mixed");
    expect(mixed.message).toContain("1. Which pitch?\n2. Delivery city?\n3. Which finish?");
    await t.close();

    await start(fakeClarifier(() => new Error("overloaded")));
    const res = await draft();
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ wording: "original", message: expect.stringContaining("1. Thread pitch not stated") });
    expect(await t.db.select().from(extractionRuns)).toMatchObject([{ kind: "clarify", status: "failed" }]);
    await t.close();

    await start();
    expect((await draft()).json().wording).toBe("original");
  });
});

describe("sent messages and answers", () => {
  it("keeps who asked and answered, and takes only settled questions off the RFQ", async () => {
    await start();
    const before = (await call("GET")).json();
    const res = await sent();
    expect(res.statusCode).toBe(201);
    const [item] = (res.json() as ClarificationListDto).items;
    expect(item).toMatchObject({ questions: OPEN, subject: "Questions", answer: null });
    expect((await call("GET")).json().missingInfo).toEqual(OPEN);

    const done = await answer(item!.id, { answer: "1.25 mm, Pune", resolved: [OPEN[0], OPEN[1], "Something else"] });
    expect(done.json().items[0].answer).toMatchObject({ text: "1.25 mm, Pune", resolved: OPEN.slice(0, 2) });
    const after = (await call("GET")).json();
    expect(after.missingInfo).toEqual(["Finish"]);
    expect(after.updatedAt).not.toBe(before.updatedAt);

    expect(code(await answer(item!.id, { answer: "again" }))).toBe("ALREADY_ANSWERED");
    const { items } = (await call("GET", "/activity")).json();
    expect(items).toMatchObject([
      { action: "clarification.answered", details: { questions: 3, resolved: 2 } },
      { action: "clarification.sent", details: { questions: 3 } },
    ]);
    expect(JSON.stringify(items)).not.toContain("Pune");
  });

  it("checks input, stale questions, roles, organization and closed RFQs", async () => {
    await start();
    const [item] = (await sent()).json().items;
    expect((await draft([])).statusCode).toBe(400);
    expect((await call("POST", "/clarifications", { questions: OPEN, subject: "S", message: " " })).statusCode).toBe(400);
    expect((await answer(item.id, { answer: " " })).statusCode).toBe(400);
    expect(code(await draft(["Not on the RFQ"]))).toBe("QUESTIONS_CHANGED");
    expect(code(await sent(["Not on the RFQ"]))).toBe("QUESTIONS_CHANGED");
    expect((await answer(rfqId, { answer: "x" })).statusCode).toBe(404);

    expect((await call("GET", "/clarifications", undefined, VIEWER)).statusCode).toBe(200);
    for (const res of [await draft(OPEN, VIEWER), await sent(OPEN, VIEWER), await answer(item.id, { answer: "x" }, VIEWER)]) expect(res.statusCode).toBe(403);
    expect((await call("GET", "/clarifications", undefined, OUTSIDER)).statusCode).toBe(404);
    for (const res of [await draft(OPEN, OUTSIDER), await sent(OPEN, OUTSIDER), await answer(item.id, { answer: "x" }, OUTSIDER)]) expect(res.statusCode).toBe(404);

    await t.db.update(rfqs).set({ outcome: "lost", closedAt: new Date() }).where(eq(rfqs.id, rfqId));
    for (const res of [await draft(), await sent(), await answer(item.id, { answer: "x" })]) expect(code(res)).toBe("RFQ_CLOSED");
    expect((await call("GET", "/clarifications")).json().items).toHaveLength(1);
  });
});
