import { readFileSync } from "node:fs";
import { buildApp } from "../../src/app.js";
import { ExtractionError, type ExtractionResult } from "../../src/extraction/extract.js";
import { RFQSchema, type RFQ } from "../../src/extraction/schema.js";
import type { Extractor } from "../../src/rfqs/service.js";
import { createTestDb } from "./db.js";

/** Ground-truth output of eval case 01, used as a realistic fake model response. */
export const sampleRfq: RFQ = RFQSchema.parse(
  JSON.parse(readFileSync("evals/expected/01-clean-email.json", "utf8")),
);

export function fakeExtractor(
  respond: (text: string) => RFQ | Error = () => sampleRfq,
): Extractor & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    info: { model: "fake-model", promptVersion: "v2", thinking: "low" },
    async extract(text): Promise<ExtractionResult> {
      calls.push(text);
      const out = respond(text);
      if (out instanceof Error) throw out;
      return {
        data: structuredClone(out),
        meta: {
          model: "fake-model",
          thinking: "low",
          modelVersion: "fake-model-001",
          promptVersion: "v2",
          latencyMs: 1234,
          inputTokens: 500,
          outputTokens: 300,
          thinkingTokens: 0,
          attempts: 1,
        },
      };
    },
  };
}

export async function createTestApp(extractor: Extractor = fakeExtractor()) {
  const t = await createTestDb();
  const app = await buildApp({ db: t.db, extractor });
  return {
    app,
    db: t.db,
    close: async () => {
      await app.close();
      await t.close();
    },
  };
}

export { ExtractionError };
