import cors from "@fastify/cors";
import swagger from "@fastify/swagger";
import swaggerUi from "@fastify/swagger-ui";
import Fastify, { type FastifyError, type FastifyServerOptions } from "fastify";
import {
  hasZodFastifySchemaValidationErrors,
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
} from "fastify-type-provider-zod";
import { DEMO_ORG_ID, type Db } from "./db/client.js";
import { healthRoutes } from "./routes/health.js";
import { rfqRoutes } from "./routes/rfqs.js";
import {
  ExtractionFailedError,
  InvalidCursorError,
  NotFoundError,
  type Extractor,
} from "./rfqs/service.js";

declare module "fastify" {
  interface FastifyRequest {
    /** Tenant for this request. Every query must be scoped by it. */
    organizationId: string;
  }
}

export interface AppOptions {
  db: Db;
  extractor: Extractor;
  logger?: FastifyServerOptions["logger"];
  corsOrigins?: string[];
}

/** Builds the Fastify app without listening, so tests can use app.inject(). */
export async function buildApp(opts: AppOptions) {
  const app = Fastify({ logger: opts.logger ?? false, bodyLimit: 1_048_576 });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  await app.register(cors, { origin: opts.corsOrigins ?? false });
  await app.register(swagger, {
    openapi: {
      info: {
        title: "QuoteFlow AI API",
        version: "0.1.0",
        description: "RFQ intake and AI extraction for B2B quoting.",
      },
    },
    transform: jsonSchemaTransform,
  });
  await app.register(swaggerUi, { routePrefix: "/docs" });

  // TEMPORARY until auth (B6): every request acts for the seeded demo organization.
  // Do not expose this API publicly before B6 replaces this with the caller's org.
  app.decorateRequest("organizationId", "");
  app.addHook("onRequest", async (req) => {
    req.organizationId = DEMO_ORG_ID;
  });

  app.setErrorHandler((err: FastifyError, req, reply) => {
    if (hasZodFastifySchemaValidationErrors(err)) {
      return reply.code(400).send({
        error: { code: "VALIDATION_ERROR", message: "Request is invalid", details: err.validation },
      });
    }
    if (err instanceof NotFoundError) {
      return reply.code(404).send({ error: { code: "NOT_FOUND", message: err.message } });
    }
    if (err instanceof InvalidCursorError) {
      return reply.code(400).send({ error: { code: "INVALID_CURSOR", message: err.message } });
    }
    if (err instanceof ExtractionFailedError) {
      req.log.warn({ rfqId: err.rfqId, err: err.message }, "extraction failed");
      return reply.code(502).send({
        error: { code: "EXTRACTION_FAILED", message: "AI extraction failed; the RFQ was saved for retry", rfqId: err.rfqId },
      });
    }
    if (err.statusCode && err.statusCode < 500) {
      return reply.code(err.statusCode).send({ error: { code: err.code ?? "BAD_REQUEST", message: err.message } });
    }
    req.log.error({ err }, "unhandled error");
    return reply.code(500).send({ error: { code: "INTERNAL", message: "Internal server error" } });
  });

  await app.register(healthRoutes);
  await app.register(rfqRoutes, { db: opts.db, extractor: opts.extractor });
  return app;
}
