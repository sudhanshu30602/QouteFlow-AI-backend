import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { Db } from "../db/client.js";
import { renderQuotePdf } from "../quotes/pdf.js";
import {
  DraftBody, IssueBody, PriceBody, PricePreview, QuoteDetail, QuoteIdParams, QuoteList, QuoteListQuery, QuoteQuery,
  Settings, SettingsBody, VersionParams,
} from "../quotes/schemas.js";
import {
  createQuote, getQuote, getSettings, issueQuote, listQuotes, previewPrices, reviseQuote, saveDraft,
  updateSettings,
} from "../quotes/service.js";
import { ErrorResponse, RfqIdParams } from "../rfqs/schemas.js";

const errors = { 400: ErrorResponse, 401: ErrorResponse, 403: ErrorResponse, 404: ErrorResponse };

export const quoteRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  app.get(
    "/v1/settings",
    { schema: { tags: ["Settings"], summary: "Get the workspace's quote settings", response: { 200: Settings, ...errors } } },
    async (req) => getSettings(db, req.organizationId),
  );

  app.put(
    "/v1/settings",
    {
      schema: {
        tags: ["Settings"],
        summary: "Replace the workspace's quote settings (owner only)",
        description: "Quote versions already saved keep the currency and rules they were made with.",
        body: SettingsBody,
        response: { 200: Settings, ...errors },
      },
    },
    async (req) => updateSettings(db, req.organizationId, req.memberRole, req.body),
  );

  app.get(
    "/v1/quotes",
    {
      schema: {
        tags: ["Quotes"],
        summary: "List quotes, most recently changed first",
        querystring: QuoteListQuery,
        response: { 200: QuoteList, ...errors },
      },
    },
    async (req) => listQuotes(db, req.organizationId, req.query.rfqId),
  );

  app.post(
    "/v1/rfqs/:id/quotes",
    {
      schema: {
        tags: ["Quotes"],
        summary: "Create the quote for a confirmed RFQ",
        description:
          "Every item needs a decision first (a product, or nothing fits). Catalogue prices are filled in only when " +
          "the product's currency and unit match; other lines start unpriced.",
        params: RfqIdParams,
        response: { 201: QuoteDetail, ...errors, 409: ErrorResponse, 422: ErrorResponse },
      },
    },
    async (req, reply) =>
      reply.code(201).send(await createQuote(db, req.organizationId, req.user.id, req.memberRole, req.params.id)),
  );

  app.get(
    "/v1/quotes/:id",
    {
      schema: {
        tags: ["Quotes"],
        summary: "Get a quote with one of its versions",
        params: QuoteIdParams,
        querystring: QuoteQuery,
        response: { 200: QuoteDetail, ...errors },
      },
    },
    async (req) => getQuote(db, req.organizationId, req.params.id, req.query.version),
  );

  app.post(
    "/v1/quotes/:id/price",
    {
      schema: {
        tags: ["Quotes"],
        summary: "Calculate totals for unsaved edits",
        description: "Same calculation and checks as saving, without saving. Use it to show totals while editing.",
        params: QuoteIdParams,
        body: PriceBody,
        response: { 200: PricePreview, ...errors, 422: ErrorResponse },
      },
    },
    async (req) => previewPrices(db, req.organizationId, req.memberRole, req.params.id, req.body),
  );

  app.put(
    "/v1/quotes/:id/draft",
    {
      schema: {
        tags: ["Quotes"],
        summary: "Replace the draft version's lines, charges and terms",
        params: QuoteIdParams,
        body: DraftBody,
        response: { 200: QuoteDetail, ...errors, 409: ErrorResponse, 422: ErrorResponse },
      },
    },
    async (req) => saveDraft(db, req.organizationId, req.memberRole, req.params.id, req.body),
  );

  app.post(
    "/v1/quotes/:id/issue",
    {
      schema: {
        tags: ["Quotes"],
        summary: "Issue the draft: freeze it so it can be sent",
        description: "Needs at least one line, every line priced, a future validity date, the customer company and the seller's legal name.",
        params: QuoteIdParams,
        body: IssueBody,
        response: { 200: QuoteDetail, ...errors, 409: ErrorResponse, 422: ErrorResponse },
      },
    },
    async (req) => issueQuote(db, req.organizationId, req.user.id, req.params.id, req.body.updatedAt),
  );

  app.post(
    "/v1/quotes/:id/versions",
    {
      schema: {
        tags: ["Quotes"],
        summary: "Start a new draft version from the latest issued one",
        params: QuoteIdParams,
        response: { 200: QuoteDetail, ...errors, 409: ErrorResponse },
      },
    },
    async (req) => reviseQuote(db, req.organizationId, req.user.id, req.params.id),
  );

  app.get(
    "/v1/quotes/:id/versions/:version/pdf",
    {
      schema: {
        tags: ["Quotes"],
        summary: "Download a version as PDF",
        description: "Drawn from the stored version. Drafts are marked DRAFT and use the current seller settings.",
        params: VersionParams,
        produces: ["application/pdf"],
        response: errors,
      },
    },
    async (req, reply) => {
      const quote = await getQuote(db, req.organizationId, req.params.id, req.params.version);
      const s = await getSettings(db, req.organizationId);
      const pdf = await renderQuotePdf(quote, {
        name: s.legalName, address: s.address, email: s.email, phone: s.phone, taxId: s.taxId,
      });
      const name = `${quote.number}-v${quote.current.version}.pdf`;
      return reply
        .type("application/pdf")
        .header("content-disposition", `inline; filename="${name}"`)
        .header("cache-control", "private, no-store")
        .send(pdf as never); // binary body; the zod response schemas only describe errors
    },
  );
};
