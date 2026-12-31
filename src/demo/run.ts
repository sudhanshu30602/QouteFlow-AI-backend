/**
 * Creates the demo workspace for an account that has signed up but has no workspace yet.
 * Usage: npm run demo:seed -- demo@your-domain.example
 */
import { readFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { embedTexts } from "../ai/embed.js";
import { geminiClarifier } from "../clarifications/draft.js";
import { createDb } from "../db/client.js";
import { loadEnv } from "../env.js";
import { DEFAULT_MODEL, DEFAULT_THINKING, extractRFQ, PROMPT_VERSION } from "../extraction/extract.js";
import { transcribeDocument } from "../extraction/transcribe.js";
import { geminiRanker } from "../matching/rank.js";
import { seedDemo } from "./seed.js";

const email = process.argv[2]?.trim().toLowerCase();
if (!email?.includes("@")) {
  console.error("Usage: npm run demo:seed -- <email of the demo account>");
  process.exit(1);
}
const env = loadEnv();
const { db, close } = createDb(env.DATABASE_URL);
try {
  const users = (await db.execute(sql`select id::text as id from auth.users where lower(email) = ${email} and email_confirmed_at is not null`)) as unknown as { id: string }[];
  if (!users[0]) throw new Error("No confirmed account with this email. Sign up in the app and confirm the email first");
  const result = await seedDemo({
    db,
    extractor: {
      info: { model: DEFAULT_MODEL, promptVersion: PROMPT_VERSION, thinking: DEFAULT_THINKING },
      extract: (text) => extractRFQ(text),
      transcribe: (bytes, mimeType) => transcribeDocument(bytes, mimeType),
    },
    matcher: { embed: embedTexts, ranker: geminiRanker() },
    clarifier: geminiClarifier(),
    user: { id: users[0].id, email },
    catalogueCsv: readFileSync("evals/matching/catalogue.csv", "utf8"),
    log: (message) => console.log(message),
  });
  console.log(`Demo workspace ready with ${result.rfqs} RFQs.`);
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
} finally {
  await close();
}
