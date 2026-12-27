import { requirePermission } from "../auth/hooks.js";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { Db } from "../db/client.js";
import { renderQuotePdf } from "../quotes/pdf.js";
import {
  ApprovalQueue, DecisionBody, DraftBody, IssueBody, PriceBody, PricePreview, QuoteDetail, QuoteIdParams, QuoteList,
  QuoteListQuery, QuoteQuery, Settings, SettingsBody, VersionActionBody, VersionParams,
} from "../quotes/schemas.js";
import {
  createQuote, decideApproval, getQuote, getSettings, issueQuote, listPendingApprovals, listQuotes, previewPrices,
  reopenQuote, reviseQuote, saveDraft, submitForApproval, updateSettings,
} from "../quotes/service.js";
import { requireOpenRfq } from "../rfqs/pipeline.js";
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
      preHandler: requirePermission("manageSettings"),
      schema: {
        tags: ["Settings"],
        summary: "Replace the workspace's quote settings (owner only)",
        description: "Quote versions already saved keep the currency and rules they were made with.",
        body: SettingsBody,
        response: { 200: Settings, ...errors },
      },
    },
    async (req) => updateSettings(db, req.organizationId, req.body),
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
      preHandler: [requirePermission("editQuotes"), requireOpenRfq(db, "rfq")],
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
      reply.code(201).send(await createQuote(db, req.organizationId, req.user.id, req.params.id)),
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
      preHandler: requirePermission("editQuotes"),
      schema: {
        tags: ["Quotes"],
        summary: "Calculate totals for unsaved edits",
        description: "Same calculation and checks as saving, without saving. Use it to show totals while editing.",
        params: QuoteIdParams,
        body: PriceBody,
        response: { 200: PricePreview, ...errors, 422: ErrorResponse },
      },
    },
    async (req) => previewPrices(db, req.organizationId, req.params.id, req.body),
  );

  app.put(
    "/v1/quotes/:id/draft",
    {
      preHandler: [requirePermission("editQuotes"), requireOpenRfq(db, "quote")],
      schema: {
        tags: ["Quotes"],
        summary: "Replace the draft version's lines, charges and terms",
        params: QuoteIdParams,
        body: DraftBody,
        response: { 200: QuoteDetail, ...errors, 409: ErrorResponse, 422: ErrorResponse },
      },
    },
    async (req) => saveDraft(db, req.organizationId, req.params.id, req.body),
  );

  app.post(
    "/v1/quotes/:id/issue",
    {
      preHandler: [requirePermission("editQuotes"), requireOpenRfq(db, "quote")],
      schema: {
        tags: ["Quotes"],
        summary: "Issue the draft or approved version: freeze it so it can be sent",
        description:
          "Needs at least one line, every line priced, a future validity date, the customer company and the seller's legal name. A draft that needs approval is refused with 409 APPROVAL_REQUIRED.",
        params: QuoteIdParams,
        body: IssueBody,
        response: { 200: QuoteDetail, ...errors, 409: ErrorResponse, 422: ErrorResponse },
      },
    },
    async (req) => issueQuote(db, req.organizationId, req.user.id, req.params.id, req.body.updatedAt),
  );

  const actor = (req: { user: { id: string }; memberRole: Parameters<typeof submitForApproval>[2]["role"] }) => ({
    id: req.user.id,
    role: req.memberRole,
  });

  app.post(
    "/v1/quotes/:id/submit",
    {
      preHandler: [requirePermission("editQuotes"), requireOpenRfq(db, "quote")],
      schema: {
        tags: ["Approvals"],
        summary: "Ask for approval: locks the draft until someone decides",
        description: "Refused with 409 APPROVAL_NOT_NEEDED if the approval rules don't apply to this quote.",
        params: QuoteIdParams,
        body: VersionActionBody,
        response: { 200: QuoteDetail, ...errors, 409: ErrorResponse, 422: ErrorResponse },
      },
    },
    async (req) => submitForApproval(db, req.organizationId, actor(req), req.params.id, req.body.updatedAt),
  );

  app.post(
    "/v1/quotes/:id/decision",
    {
      preHandler: [requirePermission("approveQuotes"), requireOpenRfq(db, "quote")],
      schema: {
        tags: ["Approvals"],
        summary: "Approve, reject or ask for changes on the version waiting for approval",
        description: "Reject and request changes need a reason and return the version to draft. You can't decide on your own submission unless you're an owner.",
        params: QuoteIdParams,
        body: DecisionBody,
        response: { 200: QuoteDetail, ...errors, 409: ErrorResponse },
      },
    },
    async (req) => decideApproval(db, req.organizationId, actor(req), req.params.id, req.body),
  );

  app.post(
    "/v1/quotes/:id/reopen",
    {
      preHandler: [requirePermission("editQuotes"), requireOpenRfq(db, "quote")],
      schema: {
        tags: ["Approvals"],
        summary: "Withdraw an approval request, or reopen an approved version for edits",
        description: "The version goes back to draft and any approval is dropped, so it has to be approved again.",
        params: QuoteIdParams,
        body: VersionActionBody,
        response: { 200: QuoteDetail, ...errors, 409: ErrorResponse },
      },
    },
    async (req) => reopenQuote(db, req.organizationId, actor(req), req.params.id, req.body.updatedAt),
  );

  app.get(
    "/v1/approvals",
    { schema: { tags: ["Approvals"], summary: "Quote versions waiting for approval, oldest first", response: { 200: ApprovalQueue, ...errors } } },
    async (req) => listPendingApprovals(db, req.organizationId),
  );

  app.post(
    "/v1/quotes/:id/versions",
    {
      preHandler: [requirePermission("editQuotes"), requireOpenRfq(db, "quote")],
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
