import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import type { z } from "zod";
import { memberships, organizations, quoteEmails, quotes, quoteVersions, rfqs } from "../src/db/schema.js";
import { demoMailer, MailError, resendMailer, type Mailer, type OutgoingEmail } from "../src/email/mailer.js";
import { failStaleEmails, type QuoteEmail, type QuoteEmails } from "../src/quotes/emails.js";
import { pricingRules } from "../src/quotes/pricing.js";
import { createTestApp, DEMO_ORG_ID, TEST_USER_ID } from "./helpers/app.js";
import { signToken } from "./helpers/auth.js";

type Email = z.infer<typeof QuoteEmail>;
type Emails = z.infer<typeof QuoteEmails>;

const VIEWER = "33333333-3333-4333-8333-333333333333";
const OUTSIDER = "55555555-5555-4555-8555-555555555555";
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

let t: Awaited<ReturnType<typeof createTestApp>>;
let quoteId: string;
let rfqId: string;
let outbox: OutgoingEmail[];
let answer: () => Promise<{ id: string | null }>;
const liveMailer: Mailer = {
  mode: "live", provider: "fake", from: "Acme <quotes@acme.example>",
  send: async (email) => {
    outbox.push(email);
    return answer();
  },
};

/** An issued quote, inserted directly: how a quote gets issued is covered in quotes.test.ts. */
async function start(mailer: Mailer = liveMailer) {
  outbox = [];
  answer = async () => ({ id: "msg_1" });
  t = await createTestApp(undefined, undefined, mailer);
  const [other] = await t.db.insert(organizations).values({ name: "Other" }).returning();
  await t.db.insert(memberships).values([
    { userId: VIEWER, organizationId: DEMO_ORG_ID, role: "viewer" },
    { userId: OUTSIDER, organizationId: other!.id, role: "owner" },
  ]);
  const [rfq] = await t.db.insert(rfqs).values({ organizationId: DEMO_ORG_ID, sourceText: "x", status: "reviewed" }).returning();
  rfqId = rfq!.id;
  const [q] = await t.db.insert(quotes).values({ organizationId: DEMO_ORG_ID, rfqId, number: 7, createdBy: TEST_USER_ID }).returning();
  quoteId = q!.id;
  await addVersion(1, {});
}
const addVersion = (version: number, change: Partial<typeof quoteVersions.$inferInsert>) =>
  t.db.insert(quoteVersions).values({
    quoteId, version, status: "issued", currency: "INR", pricingRules: pricingRules("INR", 10), validUntil: day(10),
    customer: { name: "Northwind", contactName: "Priya Nair", address: null, email: "priya@northwind.example", phone: null },
    seller: { name: "Acme Pvt Ltd", address: null, email: "sales@acme.example", phone: null },
    issuedAt: new Date(), createdBy: TEST_USER_ID, ...change,
  });

const call = async (method: "GET" | "POST", url: string, payload?: object, sub?: string) =>
  t.app.inject({ method, url, payload, headers: sub ? { authorization: `Bearer ${await signToken({ sub })}` } : {} });
const body = (change = {}) => ({
  requestId: randomUUID(), version: 1, to: ["priya@northwind.example"], cc: [], subject: "Quotation Q-0007", message: "Please find it attached.", ...change,
});
const send = (change = {}, sub?: string) => call("POST", `/v1/quotes/${quoteId}/emails`, body(change), sub);
const list = async (): Promise<Emails> => (await call("GET", `/v1/quotes/${quoteId}/emails`)).json();
const retry = (id: string) => call("POST", `/v1/quotes/${quoteId}/emails/${id}/retry`);

describe("sending a quote", () => {
  afterEach(() => t.close());

  it("suggests an email, sends it with the version's PDF and keeps the record", async () => {
    await start();
    const before = await list();
    expect(before).toMatchObject({
      mode: "live", from: "Acme <quotes@acme.example>", replyTo: "sales@acme.example", blocked: null, items: [],
      draft: { version: 1, to: ["priya@northwind.example"], subject: "Quotation Q-0007 from Acme Pvt Ltd", fileName: "Q-0007-v1.pdf" },
    });
    expect(before.draft!.message).toMatch(/^Dear Priya Nair,/);

    const res = await send({ to: ["Priya@northwind.example", "priya@northwind.example"], cc: ["boss@northwind.example"] });
    expect(res.statusCode).toBe(201);
    const email: Email = res.json();
    expect(email).toMatchObject({ status: "sent", version: 1, attempts: 1, error: null, by: "user@example.com" });
    expect(email.sentAt).not.toBeNull();
    expect(outbox).toHaveLength(1);
    expect(outbox[0]).toMatchObject({ idempotencyKey: email.id, cc: ["boss@northwind.example"], replyTo: "sales@acme.example" });
    expect(outbox[0]!.to).toHaveLength(1); // the same address twice is one recipient
    expect(outbox[0]!.attachment.fileName).toBe("Q-0007-v1.pdf");
    expect(outbox[0]!.attachment.content.subarray(0, 5).toString()).toBe("%PDF-");
    expect((await list()).items).toEqual([email]);
  });

  it("demo mode never says sent", async () => {
    await start(demoMailer);
    expect(await list()).toMatchObject({ mode: "demo", from: null });
    expect((await send()).json()).toMatchObject({ status: "demo", sentAt: null, error: null });
  });

  it("the same request sends once, even when it arrives twice at the same time", async () => {
    await start();
    const requestId = randomUUID();
    const [a, b] = await Promise.all([send({ requestId }), send({ requestId })]);
    expect(a.json().id).toBe(b.json().id);
    expect((await send({ requestId })).json()).toMatchObject({ id: a.json().id, status: "sent" });
    expect(outbox).toHaveLength(1);
    await send();
    expect(outbox).toHaveLength(2); // a new request is a new email
  });

  it("a failure stays failed until a retry, which repeats the same key and file", async () => {
    await start();
    answer = async () => { throw new MailError("The email service had a problem", "500 secret detail"); };
    const failed: Email = (await send()).json();
    expect(failed).toMatchObject({ status: "failed", error: "The email service had a problem", sentAt: null });
    answer = async () => { throw new Error("socket: secret detail"); };
    expect(JSON.stringify((await retry(failed.id)).json())).not.toContain("secret");

    answer = async () => ({ id: "msg_2" });
    const ok = await retry(failed.id);
    expect(ok.json()).toMatchObject({ id: failed.id, status: "sent", attempts: 3, error: null });
    expect(new Set(outbox.map((e) => e.idempotencyKey)).size).toBe(1);
    expect(outbox[2]!.attachment.content.equals(outbox[0]!.attachment.content)).toBe(true);
    expect((await retry(failed.id)).json().error.code).toBe("NOT_FAILED");
    expect(outbox).toHaveLength(3);

    await t.db.update(quoteEmails).set({ status: "failed", sentAt: null, createdAt: new Date(Date.now() - 24 * 3_600_000) });
    expect((await retry(failed.id)).json().error.code).toBe("RETRY_EXPIRED");
  });

  it("an interrupted send becomes failed, but not one that is still running", async () => {
    await start();
    const { id } = (await send()).json();
    await t.db.update(quoteEmails).set({ status: "sending", sentAt: null, claimedAt: new Date() }).where(eq(quoteEmails.id, id));
    expect(await failStaleEmails(t.db)).toEqual([]);
    await t.db.update(quoteEmails).set({ claimedAt: new Date(Date.now() - 5 * 60_000) }).where(eq(quoteEmails.id, id));
    expect(await failStaleEmails(t.db)).toEqual([id]);
    expect((await list()).items[0]!.error).toMatch(/may or may not have gone out/);
  });

  it("only the latest issued, still valid version of an open RFQ can be sent", async () => {
    await start();
    for (const status of ["draft", "pending_approval", "approved"] as const) {
      await t.db.update(quoteVersions).set({ status });
      const res = await send();
      expect([status, res.statusCode, res.json().error.code]).toEqual([status, 409, "NOT_SENDABLE"]);
      expect(await list()).toMatchObject({ draft: null, blocked: expect.stringMatching(/Issue/) });
    }
    await t.db.update(quoteVersions).set({ status: "issued", validUntil: day(-1) });
    expect((await send()).json().error.message).toMatch(/validity/);
    await t.db.update(quoteVersions).set({ validUntil: day(1) });
    await addVersion(2, {});
    expect((await send()).json().error.message).toMatch(/newer version/);
    expect((await send({ version: 2 })).statusCode).toBe(201);
    expect((await send({ version: 3 })).statusCode).toBe(404);
    await t.db.update(rfqs).set({ outcome: "won", closedAt: new Date() }).where(eq(rfqs.id, rfqId));
    expect((await send({ version: 2 })).json().error.code).toBe("RFQ_CLOSED");
    expect(outbox).toHaveLength(1);
  });

  it("checks the input, the role and the organization", async () => {
    await start();
    for (const bad of [{ to: [] }, { to: ["nope"] }, { cc: ["a@b"] }, { subject: "a\nBcc: x@y.example" }, { message: " " }, { requestId: "1" }]) {
      expect([bad, (await send(bad)).statusCode]).toEqual([bad, 400]);
    }
    expect((await send({}, VIEWER)).statusCode).toBe(403);
    expect((await send({}, OUTSIDER)).statusCode).toBe(404);
    expect((await call("GET", `/v1/quotes/${quoteId}/emails`, undefined, OUTSIDER)).statusCode).toBe(404);
    const { id } = (await send()).json();
    expect((await call("POST", `/v1/quotes/${quoteId}/emails/${id}/retry`, undefined, OUTSIDER)).statusCode).toBe(404);
    expect(outbox).toHaveLength(1);
  });
});

describe("Resend", () => {
  const email: OutgoingEmail = {
    idempotencyKey: "key-1", to: ["a@b.example"], cc: [], replyTo: "s@b.example", subject: "S", text: "T",
    attachment: { fileName: "q.pdf", content: Buffer.from("pdf") },
  };
  const mailer = (respond: () => Response | Error, seen: RequestInit[] = []) =>
    resendMailer("re_secret", "Acme <q@acme.example>", (async (_url: string, init: RequestInit) => {
      seen.push(init);
      const r = respond();
      if (r instanceof Error) throw r;
      return r;
    }) as unknown as typeof fetch);

  it("sends the documented request", async () => {
    const seen: RequestInit[] = [];
    expect(await mailer(() => Response.json({ id: "m1" }), seen).send(email)).toEqual({ id: "m1" });
    expect(seen[0]!.headers).toMatchObject({ authorization: "Bearer re_secret", "idempotency-key": "key-1" });
    expect(JSON.parse(seen[0]!.body as string)).toEqual({
      from: "Acme <q@acme.example>", to: ["a@b.example"], reply_to: "s@b.example", subject: "S", text: "T",
      attachments: [{ filename: "q.pdf", content: Buffer.from("pdf").toString("base64") }],
    });
  });

  it.each([
    [() => Response.json({ message: "owner@acme.example only" }, { status: 403 }), /refused/],
    [() => Response.json({ message: "bad" }, { status: 422 }), /rejected/],
    [() => Response.json({}, { status: 429 }), /limit/],
    [() => new Response("oops", { status: 500 }), /problem/],
    [() => Response.json({}), /problem/], // accepted without an id isn't proof
    [() => new Error("timeout"), /didn't respond/],
  ])("turns failure %# into a safe message", async (respond, message) => {
    const err = await mailer(respond).send(email).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MailError);
    expect((err as MailError).message).toMatch(message);
    expect((err as MailError).message).not.toContain("owner@");
  });
});
