import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { sampleRfq } from "./helpers/app.js";

/** Runs the real Gemini SDK against a local server that can stall, as Gemini did in live testing. */
describe("extractRFQ timeouts", () => {
  let server: Server;
  let requests = 0;
  let stallFirst = 0;
  let extractRFQ: typeof import("../src/extraction/extract.js").extractRFQ;

  beforeAll(async () => {
    server = createServer((req, res) => {
      req.resume();
      if (++requests <= stallFirst) return; // accept the request, never answer
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          candidates: [{ content: { role: "model", parts: [{ text: JSON.stringify(sampleRfq) }] } }],
        }),
      );
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    vi.stubEnv("GEMINI_API_KEY", "test-key");
    vi.stubEnv("GOOGLE_GEMINI_BASE_URL", `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    ({ extractRFQ } = await import("../src/extraction/extract.js"));
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  });
  beforeEach(() => {
    requests = 0;
  });

  it("retries a stalled call and succeeds", async () => {
    stallFirst = 1;
    const { data, meta } = await extractRFQ("rfq", { callTimeoutMs: 300 });
    expect(data.rfqReference).toBe(sampleRfq.rfqReference);
    expect(meta.attempts).toBe(2);
    expect(requests).toBe(2);
  });

  it("gives up with a clear error when every call stalls", async () => {
    stallFirst = Infinity;
    await expect(extractRFQ("rfq", { callTimeoutMs: 200, apiRetries: 1 })).rejects.toThrow(
      /after 2 attempt\(s\): no response within 200 ms/,
    );
    expect(requests).toBe(2);
  });

  it("never runs past the total budget", async () => {
    stallFirst = Infinity;
    const started = Date.now();
    await expect(extractRFQ("rfq", { callTimeoutMs: 5000, totalTimeoutMs: 400 })).rejects.toThrow(/no response/);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(requests).toBe(1);
  });
});
