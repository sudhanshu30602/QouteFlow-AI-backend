import Fastify, { type FastifyServerOptions } from "fastify";
import { healthRoutes } from "./routes/health.js";

export interface AppOptions {
  logger?: FastifyServerOptions["logger"];
}

/** Builds the Fastify app without listening, so tests can use app.inject(). */
export async function buildApp(opts: AppOptions = {}) {
  const app = Fastify({ logger: opts.logger ?? false });
  await app.register(healthRoutes);
  return app;
}
