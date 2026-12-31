import { buildApp } from "./app.js";
import { transcribeDocument } from "./extraction/transcribe.js";
import { createTokenVerifier } from "./auth/verify.js";
import { geminiClarifier } from "./clarifications/draft.js";
import { createDb } from "./db/client.js";
import { demoMailer, resendMailer } from "./email/mailer.js";
import { loadEnv } from "./env.js";
import { DEFAULT_MODEL, DEFAULT_THINKING, PROMPT_VERSION, extractRFQ } from "./extraction/extract.js";
import { embedTexts } from "./ai/embed.js";
import { geminiRanker } from "./matching/rank.js";
import type { Matcher } from "./matching/suggest.js";
import { createNotifier } from "./notifications/deliver.js";
import { embedPending } from "./products/service.js";
import { failStaleEmails } from "./quotes/emails.js";
import { failStaleExtractions, type Extractor } from "./rfqs/service.js";

const env = loadEnv();
const { db, close: closeDb } = createDb(env.DATABASE_URL);

const extractor: Extractor = {
  info: { model: DEFAULT_MODEL, promptVersion: PROMPT_VERSION, thinking: DEFAULT_THINKING },
  extract: (text) => extractRFQ(text),
  transcribe: (bytes, mimeType) => transcribeDocument(bytes, mimeType),
};

const matcher: Matcher = { embed: embedTexts, ranker: geminiRanker() };

const notifier = createNotifier(db, (err, eventId) => app.log.error({ err, eventId }, "creating notifications failed, will retry"));

const app = await buildApp({
  db,
  extractor,
  matcher,
  clarifier: geminiClarifier(),
  mailer: env.RESEND_API_KEY && env.EMAIL_FROM ? resendMailer(env.RESEND_API_KEY, env.EMAIL_FROM) : demoMailer,
  onChange: () => void notifier.kick(),
  verifyToken: createTokenVerifier(env.SUPABASE_URL),
  logger: { level: env.LOG_LEVEL },
  corsOrigins: env.CORS_ORIGINS,
  tokenPrices:
    env.AI_PRICE_INPUT_USD_PER_MTOK !== undefined && env.AI_PRICE_OUTPUT_USD_PER_MTOK !== undefined
      ? { input: env.AI_PRICE_INPUT_USD_PER_MTOK, output: env.AI_PRICE_OUTPUT_USD_PER_MTOK }
      : null,
});

// Clean up RFQs a crashed process left in "extracting": now, then every minute.
const sweepStale = async () => {
  try {
    const ids = await failStaleExtractions(db, extractor.info);
    if (ids.length) app.log.warn({ rfqIds: ids }, "marked interrupted extractions as failed");
  } catch (err) {
    app.log.error({ err }, "stale extraction sweep failed");
  }
};
// Same for emails a crashed process left in "sending".
const sweepEmails = async () => {
  try {
    const ids = await failStaleEmails(db);
    if (ids.length) app.log.warn({ emailIds: ids }, "marked interrupted emails as failed");
  } catch (err) {
    app.log.error({ err }, "stale email sweep failed");
  }
};
// Products are saved without waiting for the AI; their embeddings are filled in here.
const embedProducts = async () => {
  try {
    const count = await embedPending(db, matcher.embed);
    if (count) app.log.info({ count }, "embedded products");
  } catch (err) {
    app.log.warn({ err }, "embedding products failed, will retry");
  }
};
const sweepTimer = setInterval(() => {
  void sweepStale();
  void sweepEmails();
  void notifier.sweep();
  void embedProducts();
}, 60_000);

const shutdown = async (signal: string) => {
  app.log.info({ signal }, "shutting down");
  clearInterval(sweepTimer);
  await app.close();
  await closeDb();
  process.exit(0);
};
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));

await app.listen({ host: env.HOST, port: env.PORT });
void sweepStale();
void sweepEmails();
void notifier.sweep();
void embedProducts();
