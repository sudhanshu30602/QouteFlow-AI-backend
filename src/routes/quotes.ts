import { requirePermission } from "../auth/hooks.js";
import { can } from "../auth/permissions.js";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { Db } from "../db/client.js";
import type { Mailer } from "../email/mailer.js";
import {
  EmailParams, getQuoteEmails, QuoteEmail, QuoteEmails, retryQuoteEmail, sendQuote, SendQuoteBody,
} from "../quotes/emails.js";
import { currentLogo, setLogo, versionLogo } from "../quotes/logo.js";
import { renderQuotePdf } from "../quotes/pdf.js";
import {
  ApprovalQueue, DecisionBody, DraftBody, IssueBody, LogoBody, PriceBody, PricePreview, QuoteCosts, QuoteDetail, QuoteIdParams, QuoteList,
  QuoteListQuery, QuoteQuery, Settings, SettingsBody, VersionActionBody, VersionParams,
} from "../quotes/schemas.js";
import {
  createQuote, decideApproval, getQuote, getQuoteCosts, getSettings, issueQuote, listPendingApprovals, listQuotes, previewPrices,
  reopenQuote, reviseQuote, saveDraft, submitForApproval, updateSettings,
} from "../quotes/service.js";
import { requireOpenRfq } from "../rfqs/pipeline.js";
import { NotFoundError } from "../rfqs/service.js";
import { ErrorResponse, RfqIdParams } from "../rfqs/schemas.js";

const LogoSaved = Settings.pick({ logoId: true });
const errors = { 400: ErrorResponse, 401: ErrorResponse, 403: ErrorResponse, 404: ErrorResponse };

export const quoteRoutes: FastifyPluginAsyncZod<{ db: Db; mailer: Mailer }> = async (app, { db, mailer }) => {
  app.get(
    "/v1/settings",
    { schema: { tags: ["Settings"], summary: "Get the workspace's quote settings", response: { 200: Settings, ...errors } } },
    async (req) => {
      const { minMarginPercent, ...settings } = await getSettings(db, req.organizationId);
      return can(req.memberRole, "viewCosts") ? { ...settings, minMarginPercent } : settings;
    },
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
    async (req) => updateSettings(db, req.organizationId, req.user.id, req.body),
  );

  app.get(
    "/v1/settings/logo",
    { schema: { tags: ["Settings"], summary: "The company logo as printed on quotes (PNG)", produces: ["image/png"], response: errors } },
    async (req, reply) => {
      const logo = await currentLogo(db, req.organizationId);
      if (!logo) throw new NotFoundError("Logo");
      return reply
        .type("image/png")
        .header("x-content-type-options", "nosniff")
        .header("cache-control", "private, no-store")
        .send(logo as never); // binary body; the zod response schemas only describe errors
    },
  );

  app.put(
    "/v1/settings/logo",
    {
      preHandler: requirePermission("manageSettings"),
      // base64 makes a 2 MB file about 2.8 MB of JSON
      bodyLimit: 3_000_000,
      schema: {
        tags: ["Settings"],
        summary: "Set or remove the company logo printed on quotes",
        description: "Issued quote versions keep the logo they were issued with, or none.",
        body: LogoBody,
        response: { 200: LogoSaved, ...errors, 413: ErrorResponse },
      },
    },
    async (req) => ({
      logoId: await setLogo(db, req.organizationId, req.user.id, req.body.data === null ? null : Buffer.from(req.body.data, "base64")),
    }),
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

  app.get(
    "/v1/quotes/:id/costs",
    {
      preHandler: requirePermission("viewCosts"),
      schema: {
        tags: ["Quotes"],
        summary: "Costs and margins of one of its versions",
        description:
          "Costs come from the catalogue each time the draft is saved, then stay with the version. " +
          "They are never part of the quote, its PDF or its emails.",
        params: QuoteIdParams,
        querystring: QuoteQuery,
        response: { 200: QuoteCosts, ...errors },
      },
    },
    async (req) => getQuoteCosts(db, req.organizationId, req.params.id, req.query.version),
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
    async (req) => previewPrices(db, req.organizationId, req.params.id, req.body, can(req.memberRole, "viewCosts")),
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
    async (req) => saveDraft(db, req.organizationId, req.user.id, req.params.id, req.body),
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
      }, await versionLogo(db, req.organizationId, quote.id, quote.current));
      const name = `${quote.number}-v${quote.current.version}.pdf`;
      return reply
        .type("application/pdf")
        .header("content-disposition", `inline; filename="${name}"`)
        .header("cache-control", "private, no-store")
        .send(pdf as never); // binary body; the zod response schemas only describe errors
    },
  );

  app.get(
    "/v1/quotes/:id/emails",
    {
      schema: {
        tags: ["Sending"],
        summary: "Emails of this quote, and a suggested one for the latest version",
        params: QuoteIdParams,
        response: { 200: QuoteEmails, ...errors },
      },
    },
    async (req) => getQuoteEmails(db, mailer, req.organizationId, req.params.id),
  );

  app.post(
    "/v1/quotes/:id/emails",
    {
      preHandler: [requirePermission("editQuotes"), requireOpenRfq(db, "quote")],
      schema: {
        tags: ["Sending"],
        summary: "Email an issued version to the customer with its PDF",
        description:
          "Always answers with the recorded email: check its status. failed: the email service didn't accept it. " +
          "demo: no email service is connected, so nothing was sent. 409 NOT_SENDABLE unless it is the latest, issued, still valid version.",
        params: QuoteIdParams,
        body: SendQuoteBody,
        response: { 201: QuoteEmail, ...errors, 409: ErrorResponse },
      },
    },
    async (req, reply) =>
      reply.code(201).send(
        await sendQuote(db, mailer, req.organizationId, req.user.id, req.params.id, req.body, (info, message) => req.log.warn(info, message)),
      ),
  );

  app.post(
    "/v1/quotes/:id/emails/:emailId/retry",
    {
      preHandler: [requirePermission("editQuotes"), requireOpenRfq(db, "quote")],
      schema: {
        tags: ["Sending"],
        summary: "Try a failed email again",
        description: "Sends the same content under the same idempotency key, so the customer can't get it twice. Possible for 23 hours.",
        params: EmailParams,
        response: { 200: QuoteEmail, ...errors, 409: ErrorResponse },
      },
    },
    async (req) =>
      retryQuoteEmail(db, mailer, req.organizationId, req.user.id, req.params.id, req.params.emailId, (info, message) => req.log.warn(info, message)),
  );
};
