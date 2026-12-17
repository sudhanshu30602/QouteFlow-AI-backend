import { readFileSync } from "node:fs";
import type { InjectOptions } from "fastify";
import { buildApp } from "../../src/app.js";
import { ExtractionError, type ExtractionResult } from "../../src/extraction/extract.js";
import { RFQSchema, type RFQ } from "../../src/extraction/schema.js";
import type { Extractor } from "../../src/rfqs/service.js";
import { memberships } from "../../src/db/schema.js";
import { signToken, testVerifier } from "./auth.js";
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

/** Seeded by migration 0001; the default test user belongs to it. */
export const DEMO_ORG_ID = "00000000-0000-4000-8000-000000000001";
export const TEST_USER_ID = "11111111-1111-4111-8111-111111111111";

/**
 * `app.inject` sends the default test user's token unless the request sets its
 * own authorization header; `rawApp` sends exactly what it is given.
 */
export async function createTestApp(extractor: Extractor = fakeExtractor()) {
  const t = await createTestDb();
  await t.db.insert(memberships).values({ userId: TEST_USER_ID, organizationId: DEMO_ORG_ID, role: "owner" });
  const rawApp = await buildApp({ db: t.db, extractor, verifyToken: testVerifier });
  const authorization = `Bearer ${await signToken({ sub: TEST_USER_ID })}`;
  return {
    app: {
      inject: (opts: InjectOptions) => rawApp.inject({ ...opts, headers: { authorization, ...opts.headers } }),
    },
    rawApp,
    db: t.db,
    close: async () => {
      await rawApp.close();
      await t.close();
    },
  };
}

export { ExtractionError };
