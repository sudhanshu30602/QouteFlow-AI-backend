import { readFileSync } from "node:fs";
import type { InjectOptions } from "fastify";
import { buildApp } from "../../src/app.js";
import { ExtractionError, type ExtractionResult } from "../../src/extraction/extract.js";
import { RFQSchema, type RFQ } from "../../src/extraction/schema.js";
import type { Extractor } from "../../src/rfqs/service.js";
import type { RankInput, Ranking } from "../../src/matching/rank.js";
import type { Clarifier } from "../../src/clarifications/draft.js";
import type { Mailer } from "../../src/email/mailer.js";
import type { Matcher } from "../../src/matching/suggest.js";
import { EMBEDDING_DIMENSIONS, memberships } from "../../src/db/schema.js";
import { signToken, testVerifier } from "./auth.js";
import { createTestDb } from "./db.js";

/** Ground-truth output of eval case 01, used as a realistic fake model response. */
export const sampleRfq: RFQ = RFQSchema.parse(
  JSON.parse(readFileSync("evals/expected/01-clean-email.json", "utf8")),
);

/** Fake AI. `read` fakes the document reader; by default every document reads as one line of text. */
export function fakeExtractor(
  respond: (text: string) => RFQ | Error = () => sampleRfq,
  read: (bytes: Uint8Array) => { text: string; readable: boolean; problem?: string } | Error = () => ({
    text: "Transcribed RFQ text",
    readable: true,
  }),
): Extractor & { calls: string[]; reads: number } {
  const calls: string[] = [];
  const self = {
    calls,
    reads: 0,
    async transcribe(bytes: Uint8Array) {
      self.reads++;
      const out = read(bytes);
      if (out instanceof Error) throw out;
      return {
        text: out.text,
        readable: out.readable,
        problem: out.problem ?? null,
        meta: {
          model: "fake-model", modelVersion: "fake-model-001", promptVersion: "t1",
          latencyMs: 2000, inputTokens: 1500, outputTokens: 400, thinkingTokens: 0, attempts: 1,
        },
      };
    },
    info: { model: "fake-model", promptVersion: "v2", thinking: "low" },
    async extract(text: string): Promise<ExtractionResult> {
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
  return self;
}

/** Embeds by hashing words, so texts sharing words are close. By default nothing fits. */
export function fakeMatcher(
  rank: (input: RankInput) => (Ranking | null)[] = (input) =>
    input.map(() => ({ fits: [], reason: "Nothing fits.", confidence: "high" })),
): Matcher & { calls: RankInput[] } {
  const calls: RankInput[] = [];
  return {
    calls,
    embed: async (texts) =>
      texts.map((text) => {
        const v = new Array<number>(EMBEDDING_DIMENSIONS).fill(0.001);
        for (const word of text.split(/\W+/)) {
          let h = 0;
          for (const c of word) h = (h * 31 + c.charCodeAt(0)) % EMBEDDING_DIMENSIONS;
          v[h]! += 1;
        }
        return v;
      }),
    ranker: {
      info: { model: "fake-model", promptVersion: "v1" },
      async rank(input) {
        calls.push(input);
        return { rankings: rank(input), inputTokens: 100, outputTokens: 20 };
      },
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
export async function createTestApp(extractor: Extractor = fakeExtractor(), matcher: Matcher = fakeMatcher(), mailer?: Mailer, clarifier?: Clarifier) {
  const t = await createTestDb();
  await t.db.insert(memberships).values({ userId: TEST_USER_ID, organizationId: DEMO_ORG_ID, role: "owner" });
  const rawApp = await buildApp({ db: t.db, extractor, matcher, mailer, clarifier, verifyToken: testVerifier });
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
