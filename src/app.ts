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
import { AccessTurnedOffError, authenticate, NoOrganizationError, requireOrganization } from "./auth/hooks.js";
import { ForbiddenError } from "./auth/permissions.js";
import { AuthUnavailableError, UnauthorizedError, type TokenVerifier } from "./auth/verify.js";
import type { Db } from "./db/client.js";
import { demoMailer, type Mailer } from "./email/mailer.js";
import { AlreadyMemberError, TeamError } from "./organizations/service.js";
import { teamRoutes } from "./routes/team.js";
import { customerRoutes } from "./routes/customers.js";
import { CustomerError, DuplicateCustomerError } from "./customers/service.js";
import { accountRoutes } from "./routes/account.js";
import { healthRoutes } from "./routes/health.js";
import { matchRoutes } from "./routes/matches.js";
import { productRoutes } from "./routes/products.js";
import { activityRoutes } from "./routes/activity.js";
import type { Clarifier } from "./clarifications/draft.js";
import { ClarificationError } from "./clarifications/service.js";
import { clarificationRoutes } from "./routes/clarifications.js";
import { dashboardRoutes } from "./routes/dashboard.js";
import { notificationRoutes } from "./routes/notifications.js";
import { followUpRoutes } from "./routes/followups.js";
import { FollowUpFinishedError } from "./followups/service.js";
import { quoteRoutes } from "./routes/quotes.js";
import { usageRoutes } from "./routes/usage.js";
import type { TokenPrices } from "./usage/service.js";
import { LogoRejectedError } from "./quotes/logo.js";
import { QuoteError } from "./quotes/service.js";
import { rfqRoutes } from "./routes/rfqs.js";
import { MatchError } from "./matching/service.js";
import type { Matcher } from "./matching/suggest.js";
import { ImportError } from "./products/import.js";
import { DuplicateSkuError } from "./products/service.js";
import { PipelineError } from "./rfqs/pipeline.js";
import { ReviewError } from "./rfqs/review.js";
import {
  DocumentRejectedError,
  ExtractionFailedError,
  InvalidCursorError,
  NotFoundError,
  type Extractor,
} from "./rfqs/service.js";

export interface AppOptions {
  db: Db;
  extractor: Extractor;
  matcher: Matcher;
  /** Words questions for customers. Without it, or when it fails, drafts use the questions as they are. */
  clarifier?: Clarifier;
  /** Sends quotes to customers. Default: demo mode, nothing is sent. */
  mailer?: Mailer;
  verifyToken: TokenVerifier;
  /** Called after a successful write, once the response is sent. Used to deliver notifications. */
  onChange?: () => void;
  logger?: FastifyServerOptions["logger"];
  corsOrigins?: string[];
  /** Token prices for cost estimates on the AI usage page; null = not configured. */
  tokenPrices?: TokenPrices | null;
}

/** Builds the Fastify app without listening, so tests can use app.inject(). */
export async function buildApp(opts: AppOptions) {
  const app = Fastify({ logger: opts.logger ?? false, bodyLimit: 1_048_576 });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  await app.register(cors, { origin: opts.corsOrigins ?? false, methods: ["GET", "HEAD", "POST", "PUT"] });
  await app.register(swagger, {
    openapi: {
      info: {
        title: "QuoteFlow AI API",
        version: "0.1.0",
        description: "RFQ intake, AI extraction, product matching and quotations for B2B quoting.",
      },
      components: {
        securitySchemes: {
          bearerAuth: { type: "http", scheme: "bearer", bearerFormat: "JWT", description: "Supabase access token" },
        },
      },
      security: [{ bearerAuth: [] }],
    },
    transform: jsonSchemaTransform,
  });
  await app.register(swaggerUi, { routePrefix: "/docs" });

  app.setErrorHandler((err: FastifyError, req, reply) => {
    if (hasZodFastifySchemaValidationErrors(err)) {
      return reply.code(400).send({
        error: { code: "VALIDATION_ERROR", message: "Request is invalid", details: err.validation },
      });
    }
    if (err instanceof UnauthorizedError) {
      return reply
        .code(401)
        .header("www-authenticate", "Bearer")
        .send({ error: { code: err.code, message: err.message } });
    }
    if (err instanceof NoOrganizationError) {
      return reply.code(403).send({ error: { code: "NO_ORGANIZATION", message: err.message } });
    }
    if (err instanceof AccessTurnedOffError) {
      return reply.code(403).send({ error: { code: "ACCESS_TURNED_OFF", message: err.message } });
    }
    if (err instanceof ForbiddenError) {
      return reply.code(403).send({ error: { code: "FORBIDDEN", message: err.message } });
    }
    if (err instanceof TeamError) {
      return reply.code(err.statusCode).send({ error: { code: err.code, message: err.message } });
    }
    if (err instanceof AlreadyMemberError) {
      return reply.code(409).send({ error: { code: "ALREADY_MEMBER", message: err.message } });
    }
    if (err instanceof AuthUnavailableError) {
      req.log.error({ err }, "cannot verify tokens");
      return reply
        .code(503)
        .send({ error: { code: "AUTH_UNAVAILABLE", message: "Sign-in check is unavailable, try again" } });
    }
    if (err instanceof NotFoundError) {
      return reply.code(404).send({ error: { code: "NOT_FOUND", message: err.message } });
    }
    if (err instanceof ReviewError) {
      return reply
        .code(err.statusCode)
        .send({ error: { code: err.code, message: err.message, ...(err.details && { details: err.details }) } });
    }
    if (err instanceof QuoteError) {
      return reply
        .code(err.statusCode)
        .send({ error: { code: err.code, message: err.message, ...(err.details && { details: err.details }) } });
    }
    if (err instanceof ClarificationError) {
      return reply.code(409).send({ error: { code: err.code, message: err.message } });
    }
    if (err instanceof PipelineError) {
      return reply.code(err.statusCode).send({ error: { code: err.code, message: err.message } });
    }
    if (err instanceof FollowUpFinishedError) {
      return reply.code(409).send({ error: { code: "FOLLOW_UP_FINISHED", message: err.message } });
    }
    if (err instanceof MatchError) {
      return reply.code(err.statusCode).send({ error: { code: err.code, message: err.message } });
    }
    if (err instanceof DuplicateCustomerError) {
      return reply
        .code(409)
        .send({ error: { code: "DUPLICATE_CUSTOMER", message: err.message, details: { customerId: err.customerId } } });
    }
    if (err instanceof CustomerError) {
      return reply.code(err.statusCode).send({ error: { code: err.code, message: err.message } });
    }
    if (err instanceof DuplicateSkuError) {
      return reply.code(409).send({ error: { code: "DUPLICATE_SKU", message: err.message } });
    }
    if (err instanceof ImportError) {
      return reply
        .code(400)
        .send({ error: { code: "IMPORT_INVALID", message: err.message, ...(err.details && { details: err.details }) } });
    }
    if (err instanceof DocumentRejectedError) {
      return reply.code(400).send({ error: { code: "DOCUMENT_REJECTED", message: err.message } });
    }
    if (err instanceof LogoRejectedError) {
      return reply.code(400).send({ error: { code: "LOGO_REJECTED", message: err.message } });
    }
    if (err instanceof InvalidCursorError) {
      return reply.code(400).send({ error: { code: "INVALID_CURSOR", message: err.message } });
    }
    if (err instanceof ExtractionFailedError) {
      req.log.warn({ rfqId: err.rfqId, err: err.message }, "extraction failed");
      return reply.code(502).send({
        error: { code: "EXTRACTION_FAILED", message: err.publicMessage ?? "AI extraction failed; the RFQ was saved for retry", rfqId: err.rfqId },
      });
    }
    if (err.statusCode && err.statusCode < 500) {
      return reply.code(err.statusCode).send({ error: { code: err.code ?? "BAD_REQUEST", message: err.message } });
    }
    req.log.error({ err }, "unhandled error");
    return reply.code(500).send({ error: { code: "INTERNAL", message: "Internal server error" } });
  });

  await app.register(healthRoutes);

  // Everything registered in here needs a valid token; the inner scope also needs an organization.
  await app.register(async (signedIn) => {
    signedIn.addHook("onRequest", authenticate(opts.verifyToken));
    await signedIn.register(accountRoutes, { db: opts.db });

    await signedIn.register(async (tenant) => {
      tenant.addHook("onRequest", requireOrganization(opts.db));
      tenant.addHook("onResponse", async (req, reply) => {
        if (req.method !== "GET" && reply.statusCode < 400 && !req.url.startsWith("/v1/notifications")) opts.onChange?.();
      });
      await tenant.register(rfqRoutes, { db: opts.db, extractor: opts.extractor });
      await tenant.register(productRoutes, { db: opts.db });
      await tenant.register(customerRoutes, { db: opts.db });
      await tenant.register(matchRoutes, { db: opts.db, matcher: opts.matcher });
      await tenant.register(quoteRoutes, { db: opts.db, mailer: opts.mailer ?? demoMailer });
      await tenant.register(clarificationRoutes, { db: opts.db, clarifier: opts.clarifier });
      await tenant.register(dashboardRoutes, { db: opts.db });
      await tenant.register(activityRoutes, { db: opts.db });
      await tenant.register(followUpRoutes, { db: opts.db });
      await tenant.register(notificationRoutes, { db: opts.db });
      await tenant.register(teamRoutes, { db: opts.db });
      await tenant.register(usageRoutes, { db: opts.db, prices: opts.tokenPrices ?? null });
    });
  });
  return app;
}
