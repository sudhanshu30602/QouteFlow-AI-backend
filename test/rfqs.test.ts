import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { DEMO_ORG_ID } from "../src/db/client.js";
import { organizations, rfqs } from "../src/db/schema.js";
import { failStaleExtractions, sanitizeForStorage } from "../src/rfqs/service.js";
import { createTestApp, ExtractionError, fakeExtractor, sampleRfq } from "./helpers/app.js";

type TestApp = Awaited<ReturnType<typeof createTestApp>>;
let t: TestApp | undefined;
afterEach(async () => {
  await t?.close();
  t = undefined;
});

const extract = (app: TestApp["app"], text: unknown) =>
  app.inject({ method: "POST", url: "/v1/rfqs/extract", payload: { text } });

describe("POST /v1/rfqs/extract", () => {
  it("stores the extracted RFQ, its items and the extraction run", async () => {
    const extractor = fakeExtractor();
    t = await createTestApp(extractor);
    const res = await extract(t.app, "  Please quote 2000 hex bolts  ");

    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(extractor.calls).toEqual(["Please quote 2000 hex bolts"]); // trimmed
    expect(body.status).toBe("extracted");
    expect(body.customer.company).toBe(sampleRfq.customer.company);
    expect(body.requestedDeliveryDate).toBe("2027-01-15");
    expect(body.currency).toBe("INR");
    expect(body.items).toHaveLength(4);
    expect(body.items[0]).toMatchObject({ position: 0, quantity: 2000, unit: "pcs", targetPrice: 6.5 });
    expect(body.latestExtraction).toMatchObject({
      status: "succeeded",
      model: "fake-model",
      promptVersion: "v2",
      latencyMs: 1234,
      inputTokens: 500,
    });

    const again = await t.app.inject({ method: "GET", url: `/v1/rfqs/${body.id}` });
    expect(again.json()).toEqual(body);
  });

  it("keeps the RFQ and records a failed run when extraction fails", async () => {
    t = await createTestApp(fakeExtractor(() => new ExtractionError("model returned garbage")));
    const res = await extract(t.app, "some rfq");

    expect(res.statusCode).toBe(502);
    const { error } = res.json();
    expect(error.code).toBe("EXTRACTION_FAILED");
    expect(error.message).not.toContain("garbage"); // internals stay in logs/DB

    const saved = (await t.app.inject({ method: "GET", url: `/v1/rfqs/${error.rfqId}` })).json();
    expect(saved.status).toBe("extraction_failed");
    expect(saved.sourceText).toBe("some rfq");
    expect(saved.latestExtraction).toMatchObject({ status: "failed", error: "model returned garbage" });
  });

  it.each([
    ["empty", "   "],
    ["too long", "x".repeat(50_001)],
    ["not a string", 42],
  ])("rejects %s text with 400", async (_name, text) => {
    const extractor = fakeExtractor();
    t = await createTestApp(extractor);
    const res = await extract(t.app, text);
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("VALIDATION_ERROR");
    expect(extractor.calls).toHaveLength(0);
  });

  it("turns values the database can't hold into null + a question", async () => {
    t = await createTestApp(
      fakeExtractor(() => ({ ...sampleRfq, requestedDeliveryDate: "2027-02-30", currency: "Rs" })),
    );
    const body = (await extract(t.app, "rfq")).json();
    expect(body.requestedDeliveryDate).toBeNull();
    expect(body.currency).toBeNull();
    expect(body.missingInfo.join(" ")).toMatch(/delivery date.*currency/);
  });
});

describe("failStaleExtractions", () => {
  it("fails only old RFQs still extracting, and records why", async () => {
    const extractor = fakeExtractor();
    t = await createTestApp(extractor);
    const old = new Date(Date.now() - 10 * 60_000);
    const base = { organizationId: DEMO_ORG_ID, sourceText: "rfq" };
    const rows = await t.db
      .insert(rfqs)
      .values([
        { ...base, status: "extracting", createdAt: old },
        { ...base, status: "extracting" }, // still running
        { ...base, status: "extracted", createdAt: old },
      ])
      .returning();
    const [stuck, running, done] = rows.map((r) => r.id);

    expect(await failStaleExtractions(t.db, extractor.info)).toEqual([stuck]);
    expect(await failStaleExtractions(t.db, extractor.info)).toEqual([]); // idempotent

    const get = async (id: string) => (await t!.app.inject({ method: "GET", url: `/v1/rfqs/${id}` })).json();
    expect(await get(stuck!)).toMatchObject({
      status: "extraction_failed",
      latestExtraction: { status: "failed", error: expect.stringContaining("interrupted") },
    });
    expect((await get(running!)).status).toBe("extracting");
    expect((await get(done!)).status).toBe("extracted");
  });
});

describe("sanitizeForStorage", () => {
  it("keeps valid values and normalises currency case", () => {
    const out = sanitizeForStorage({ ...sampleRfq, currency: "inr" });
    expect(out.currency).toBe("INR");
    expect(out.requestedDeliveryDate).toBe("2027-01-15");
    expect(out.missingInfo).toEqual(sampleRfq.missingInfo);
  });
});

describe("GET /v1/rfqs/:id", () => {
  it("returns 404 for an unknown id and 400 for a malformed one", async () => {
    t = await createTestApp();
    expect((await t.app.inject({ method: "GET", url: `/v1/rfqs/${randomUUID()}` })).statusCode).toBe(404);
    expect((await t.app.inject({ method: "GET", url: "/v1/rfqs/not-a-uuid" })).statusCode).toBe(400);
  });

  it("never returns another organization's RFQ", async () => {
    t = await createTestApp();
    const [other] = await t.db.insert(organizations).values({ name: "Other Co" }).returning();
    const [foreign] = await t.db
      .insert(rfqs)
      .values({ organizationId: other!.id, sourceText: "secret", status: "extracted" })
      .returning();

    const res = await t.app.inject({ method: "GET", url: `/v1/rfqs/${foreign!.id}` });
    expect(res.statusCode).toBe(404);
    const list = (await t.app.inject({ method: "GET", url: "/v1/rfqs" })).json();
    expect(list.items.map((r: { id: string }) => r.id)).not.toContain(foreign!.id);
  });
});

describe("GET /v1/rfqs", () => {
  it("lists newest first with cursor pagination", async () => {
    t = await createTestApp();
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) ids.push((await extract(t.app, `rfq ${i}`)).json().id);

    const page1 = (await t.app.inject({ method: "GET", url: "/v1/rfqs?limit=2" })).json();
    expect(page1.items.map((r: { id: string }) => r.id)).toEqual([ids[2], ids[1]]);
    expect(page1.items[0]).toMatchObject({ itemCount: 4, status: "extracted" });
    expect(page1.nextCursor).toEqual(expect.any(String));

    const page2 = (
      await t.app.inject({ method: "GET", url: `/v1/rfqs?limit=2&cursor=${page1.nextCursor}` })
    ).json();
    expect(page2.items.map((r: { id: string }) => r.id)).toEqual([ids[0]]);
    expect(page2.nextCursor).toBeNull();
  });

  it("rejects a bad cursor and an out-of-range limit", async () => {
    t = await createTestApp();
    expect((await t.app.inject({ method: "GET", url: "/v1/rfqs?cursor=bogus" })).statusCode).toBe(400);
    expect((await t.app.inject({ method: "GET", url: "/v1/rfqs?limit=500" })).statusCode).toBe(400);
  });
});

describe("OpenAPI", () => {
  it("documents the RFQ endpoints", async () => {
    t = await createTestApp();
    const spec = (await t.app.inject({ method: "GET", url: "/docs/json" })).json();
    expect(Object.keys(spec.paths)).toEqual(
      expect.arrayContaining(["/v1/rfqs/extract", "/v1/rfqs", "/v1/rfqs/{id}"]),
    );
  });
});
