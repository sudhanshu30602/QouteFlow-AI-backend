import { buildApp } from "./app.js";
import { createTokenVerifier } from "./auth/verify.js";
import { createDb } from "./db/client.js";
import { loadEnv } from "./env.js";
import { DEFAULT_MODEL, DEFAULT_THINKING, PROMPT_VERSION, extractRFQ } from "./extraction/extract.js";
import { failStaleExtractions, type Extractor } from "./rfqs/service.js";

const env = loadEnv();
const { db, close: closeDb } = createDb(env.DATABASE_URL);

const extractor: Extractor = {
  info: { model: DEFAULT_MODEL, promptVersion: PROMPT_VERSION, thinking: DEFAULT_THINKING },
  extract: (text) => extractRFQ(text),
};

const app = await buildApp({
  db,
  extractor,
  verifyToken: createTokenVerifier(env.SUPABASE_URL),
  logger: { level: env.LOG_LEVEL },
  corsOrigins: env.CORS_ORIGINS,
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
const sweepTimer = setInterval(() => void sweepStale(), 60_000);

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
