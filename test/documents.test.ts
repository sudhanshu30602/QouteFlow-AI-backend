import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { extractionRuns, rfqDocuments } from "../src/db/schema.js";
import { sniffMime } from "../src/extraction/transcribe.js";
import { createTestApp, fakeExtractor } from "./helpers/app.js";
import { signToken } from "./helpers/auth.js";

const PDF = Buffer.from("%PDF-1.7\n1 0 obj <<>> endobj\ntrailer <<>>\n%%EOF");
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);

let t: Awaited<ReturnType<typeof createTestApp>> | undefined;
afterEach(async () => {
  await t?.close();
  t = undefined;
});

const upload = (data: Buffer, fileName = "rfq.pdf") =>
  t!.app.inject({ method: "POST", url: "/v1/rfqs/extract-document", payload: { fileName, data: data.toString("base64") } });

describe("document intake", () => {
  it("detects file types from content, not the name", () => {
    expect(sniffMime(PDF)).toBe("application/pdf");
    expect(sniffMime(PNG)).toBe("image/png");
    expect(sniffMime(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(sniffMime(Buffer.from("RIFF0000WEBPVP8 "))).toBe("image/webp");
    expect(sniffMime(Buffer.from("<html>"))).toBeNull();
  });

  it("transcribes, extracts from the transcription and keeps the file", async () => {
    const extractor = fakeExtractor(undefined, () => ({ text: "Please quote 2000 hex bolts M8", readable: true }));
    t = await createTestApp(extractor);
    const res = await upload(PDF, "enquiry scan.pdf");
    expect(res.statusCode).toBe(201);
    const rfq = res.json();
    expect(rfq).toMatchObject({
      status: "extracted",
      sourceText: "Please quote 2000 hex bolts M8",
      source: { kind: "document", document: { fileName: "enquiry scan.pdf", mimeType: "application/pdf", sizeBytes: PDF.length } },
      latestExtraction: { kind: "extract", status: "succeeded" },
    });
    expect(extractor.calls).toEqual(["Please quote 2000 hex bolts M8"]);
    expect(rfq.extracted).not.toBeNull();

    const runs = await t!.db.select().from(extractionRuns).where(eq(extractionRuns.rfqId, rfq.id));
    expect(runs.map((r) => [r.kind, r.status, r.promptVersion]).sort()).toEqual([
      ["extract", "succeeded", "v2"],
      ["transcribe", "succeeded", "t1"],
    ]);

    const file = await t!.app.inject({ method: "GET", url: `/v1/rfqs/${rfq.id}/document` });
    expect(file.statusCode).toBe(200);
    expect(file.headers["content-type"]).toBe("application/pdf");
    expect(file.headers["x-content-type-options"]).toBe("nosniff");
    expect(file.rawPayload.equals(PDF)).toBe(true);
  });

  it("keeps an unreadable document as a failed RFQ with a clear message", async () => {
    t = await createTestApp(fakeExtractor(undefined, () => ({ text: "", readable: false, problem: "the image is blurred" })));
    const res = await upload(PNG, "photo.png");
    expect(res.statusCode).toBe(502);
    const { error } = res.json();
    expect(error.code).toBe("EXTRACTION_FAILED");
    expect(error.message).toMatch(/can't be read: the image is blurred.*paste the text/);
    const rfq = (await t!.app.inject({ method: "GET", url: `/v1/rfqs/${error.rfqId}` })).json();
    expect(rfq).toMatchObject({
      status: "extraction_failed",
      source: { kind: "document", document: { mimeType: "image/png" } },
      latestExtraction: { kind: "transcribe", status: "failed" },
    });
  });

  it("marks the RFQ failed when the reader errors", async () => {
    t = await createTestApp(fakeExtractor(undefined, () => new Error("503 overloaded")));
    const res = await upload(PDF);
    expect(res.statusCode).toBe(502);
    expect(res.json().error.message).toBe("AI extraction failed; the RFQ was saved for retry");
  });

  it("rejects files that aren't documents, and stores nothing", async () => {
    const extractor = fakeExtractor();
    t = await createTestApp(extractor);
    const res = await upload(Buffer.from("<script>alert(1)</script>"), "rfq.pdf");
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("DOCUMENT_REJECTED");
    expect(extractor.reads).toBe(0);
    expect(await t!.db.select().from(rfqDocuments)).toEqual([]);
    const bad = await t!.app.inject({ method: "POST", url: "/v1/rfqs/extract-document", payload: { fileName: "x.pdf", data: "not base64!" } });
    expect(bad.statusCode).toBe(400);
  });

  it("rejects files over 5 MB", async () => {
    t = await createTestApp();
    const big = Buffer.concat([PDF, Buffer.alloc(5 * 1024 * 1024)]);
    const res = await upload(big);
    expect([400, 413]).toContain(res.statusCode);
  });

  it("serves documents only inside their organization", async () => {
    t = await createTestApp();
    const rfq = (await upload(PDF)).json();
    const other = "44444444-4444-4444-8444-444444444444";
    const auth = { authorization: `Bearer ${await signToken({ sub: other })}` };
    await t!.app.inject({ method: "POST", url: "/v1/organizations", payload: { name: "Other" }, headers: auth });
    expect((await t!.app.inject({ method: "GET", url: `/v1/rfqs/${rfq.id}/document`, headers: auth })).statusCode).toBe(404);
    const text = (await t!.app.inject({ method: "POST", url: "/v1/rfqs/extract", payload: { text: "quote 5 valves" } })).json();
    expect((await t!.app.inject({ method: "GET", url: `/v1/rfqs/${text.id}/document` })).statusCode).toBe(404);
    expect(text.source).toEqual({ kind: "text", document: null });
  });
});
