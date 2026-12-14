import { buildApp } from "./app.js";
import { createDb } from "./db/client.js";
import { loadEnv } from "./env.js";
import { DEFAULT_MODEL, DEFAULT_THINKING, PROMPT_VERSION, extractRFQ } from "./extraction/extract.js";
import type { Extractor } from "./rfqs/service.js";

const env = loadEnv();
const { db, close: closeDb } = createDb(env.DATABASE_URL);

const extractor: Extractor = {
  info: { model: DEFAULT_MODEL, promptVersion: PROMPT_VERSION, thinking: DEFAULT_THINKING },
  extract: (text) => extractRFQ(text),
};

const app = await buildApp({
  db,
  extractor,
  logger: { level: env.LOG_LEVEL },
  corsOrigins: env.CORS_ORIGINS,
});

const shutdown = async (signal: string) => {
  app.log.info({ signal }, "shutting down");
  await app.close();
  await closeDb();
  process.exit(0);
};
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));

await app.listen({ host: env.HOST, port: env.PORT });
