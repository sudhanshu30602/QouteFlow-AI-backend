import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  char,
  check,
  customType,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  vector,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import type { Action, Change, Entity } from "../audit/record.js";
import type { NotificationDetails, NotificationKind } from "../notifications/schemas.js";

/**
 * Database schema. Changes go through migrations only (`npm run db:generate`).
 *
 * Every table enables Row Level Security with NO policies: Supabase exposes the
 * public schema over its REST API to the publishable key, so without RLS anyone
 * holding that key could read RFQs. The backend connects as the database owner
 * (bypasses RLS) and enforces tenant scoping itself.
 */

const createdAt = timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = timestamp("updated_at", { withTimezone: true })
  .notNull()
  .defaultNow()
  .$onUpdate(() => new Date());

const bytea = customType<{ data: Buffer; driverData: Buffer | Uint8Array }>({
  dataType: () => "bytea",
  fromDriver: (v) => Buffer.from(v),
});

export const organizations = pgTable("organizations", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),

  // Quote settings (F12). Changing them never alters quote versions already saved.
  /** Currency of new quotes; a quote can't be created until it is set. */
  currency: char("currency", { length: 3 }),
  defaultTaxRate: numeric("default_tax_rate", { precision: 5, scale: 2, mode: "number" }).notNull().default(0),
  /** Members may give line discounts up to this; owners may give more. */
  maxDiscountPercent: numeric("max_discount_percent", { precision: 5, scale: 2, mode: "number" }).notNull().default(10),
  /** Lines with a margin below this need approval; null = margins aren't checked. */
  minMarginPercent: numeric("min_margin_percent", { precision: 5, scale: 2, mode: "number" }),
  quoteValidityDays: integer("quote_validity_days").notNull().default(30),
  /** Quotes with a grand total at or above this (in the workspace currency) need approval; null = no value limit. */
  approvalThreshold: numeric("approval_threshold", { precision: 16, scale: 3, mode: "number" }),
  /** Next quote number; taken and incremented in the same transaction that creates a quote. */
  nextQuoteNumber: integer("next_quote_number").notNull().default(1),

  // Seller details printed on quotes (F15).
  legalName: text("legal_name"),
  address: text("address"),
  email: text("email"),
  phone: text("phone"),
  taxId: text("tax_id"),
  logoId: uuid("logo_id").references((): AnyPgColumn => companyLogos.id),

  createdAt,
}).enableRLS();

/** Logos printed on quotes, as PNG. Rows are never changed or deleted, because issued versions point at them. */
export const companyLogos = pgTable(
  "company_logos",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references((): AnyPgColumn => organizations.id, { onDelete: "cascade" }),
    sha256: char("sha256", { length: 64 }).notNull(),
    data: bytea("data").notNull(),
    createdAt,
  },
  (t) => [uniqueIndex("company_logos_org_sha_idx").on(t.organizationId, t.sha256)],
).enableRLS();

/** One role per member; what each role may do is in src/auth/permissions.ts. */
export const memberRole = pgEnum("member_role", [
  "owner",
  "sales_rep",
  "admin",
  "sales_manager",
  "procurement",
  "approver",
  "viewer",
]);

/** Links a Supabase Auth user to their organization. One organization per user for now. */
export const memberships = pgTable(
  "memberships",
  {
    /** auth.users.id. No foreign key: the auth schema belongs to Supabase. */
    userId: uuid("user_id").primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    role: memberRole("role").notNull(),
    /** From the sign-in token, so teammates can be shown by email. */
    email: text("email"),
    /** Set when an admin turns access off; every request is then refused. */
    deactivatedAt: timestamp("deactivated_at", { withTimezone: true }),
    /** Kinds of notification this person turned off (F18). */
    mutedNotifications: text("muted_notifications").array().$type<NotificationKind[]>().notNull().default(sql`'{}'::text[]`),
    createdAt,
  },
  (t) => [index("memberships_org_idx").on(t.organizationId)],
).enableRLS();

/** An invitation to join an organization, accepted by signing in with the invited email. */
export const invitations = pgTable(
  "invitations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    /** Lower-cased. */
    email: text("email").notNull(),
    role: memberRole("role").notNull(),
    invitedBy: uuid("invited_by").notNull(),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt,
  },
  (t) => [
    // At most one open invitation per email per organization.
    uniqueIndex("invitations_open_idx")
      .on(t.organizationId, t.email)
      .where(sql`${t.acceptedAt} is null and ${t.revokedAt} is null`),
    index("invitations_email_idx").on(t.email),
  ],
).enableRLS();

/**
 * An organization's customers (F05). Archived, never deleted: RFQs and quotes keep pointing at them.
 * Names are unique per organization after normalising (see src/customers/text.ts).
 */
export const customers = pgTable(
  "customers",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** Normalised name; the duplicate rule. Also the list order and cursor. */
    nameKey: text("name_key").notNull(),
    contactName: text("contact_name"),
    /** Lower-cased. */
    email: text("email"),
    phone: text("phone"),
    address: text("address"),
    taxId: text("tax_id"),
    notes: text("notes"),
    /** Set while archived: hidden from pickers, still shown on RFQs and quotes that use it. */
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    createdBy: uuid("created_by").notNull(),
    createdAt,
    updatedAt,
  },
  (t) => [
    uniqueIndex("customers_org_name_idx").on(t.organizationId, t.nameKey),
    index("customers_org_email_idx").on(t.organizationId, t.email),
  ],
).enableRLS();

export const rfqStatus = pgEnum("rfq_status", [
  "extracting", // created, AI extraction in progress
  "extracted", // AI output stored, awaiting human review
  "extraction_failed",
  "reviewed", // a human confirmed the fields
]);

export const rfqSourceKind = pgEnum("rfq_source_kind", [
  "text", // pasted text
  "document", // uploaded PDF or image; sourceText holds its transcription
]);

export const rfqPriority = pgEnum("rfq_priority", ["low", "normal", "high", "urgent"]);

/** How an RFQ ended. Separate from rfq_status, which is about reading and reviewing it. */
export const rfqOutcome = pgEnum("rfq_outcome", ["won", "lost", "cancelled", "closed"]);

export const rfqs = pgTable(
  "rfqs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    status: rfqStatus("status").notNull().default("extracting"),
    sourceText: text("source_text").notNull(),
    sourceKind: rfqSourceKind("source_kind").notNull().default("text"),

    /** The customer record this RFQ belongs to, chosen by a person. null = not linked yet. */
    customerId: uuid("customer_id").references(() => customers.id),

    // Customer as written in the RFQ (and corrected in review): the original evidence,
    // kept even after the RFQ is linked to a customer record.
    customerCompany: text("customer_company"),
    customerContactName: text("customer_contact_name"),
    customerEmail: text("customer_email"),
    customerPhone: text("customer_phone"),

    rfqReference: text("rfq_reference"),
    requestedDeliveryDate: date("requested_delivery_date", { mode: "string" }),
    deliveryLocation: text("delivery_location"),
    currency: char("currency", { length: 3 }),
    paymentTerms: text("payment_terms"),
    notes: text("notes"),
    missingInfo: jsonb("missing_info").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    injectionSuspected: boolean("injection_suspected").notNull().default(false),
    confidence: numeric("confidence", { precision: 3, scale: 2, mode: "number" }),

    /** Set while status is "reviewed". */
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    /** auth.users.id of the person who confirmed the fields. */
    reviewedBy: uuid("reviewed_by"),

    // Pipeline (F08); rules in src/rfqs/pipeline.ts.
    /** The member working on it. null = unassigned. */
    ownerId: uuid("owner_id").references(() => memberships.userId),
    priority: rfqPriority("priority").notNull().default("normal"),
    /** When our quote is due, not the delivery date the customer asked for. */
    dueDate: date("due_date", { mode: "string" }),
    /** null = open. */
    outcome: rfqOutcome("outcome"),
    outcomeReason: text("outcome_reason"),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    closedBy: uuid("closed_by"),

    createdAt,
    updatedAt,
  },
  (t) => [
    index("rfqs_org_created_idx").on(t.organizationId, t.createdAt.desc()),
    index("rfqs_org_owner_idx").on(t.organizationId, t.ownerId),
    index("rfqs_org_due_idx").on(t.organizationId, t.dueDate),
    check("rfqs_closed_check", sql`(${t.outcome} is null) = (${t.closedAt} is null)`),
    index("rfqs_customer_idx").on(t.customerId),
  ],
).enableRLS();

export const rfqItems = pgTable(
  "rfq_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    rfqId: uuid("rfq_id")
      .notNull()
      .references(() => rfqs.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    /** Index in the extraction output's lineItems. null = added by a person. */
    extractedIndex: integer("extracted_index"),
    description: text("description").notNull(),
    productCode: text("product_code"),
    quantity: numeric("quantity", { precision: 14, scale: 3, mode: "number" }),
    unit: text("unit"),
    specs: jsonb("specs").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    targetPrice: numeric("target_price", { precision: 14, scale: 4, mode: "number" }),
    createdAt,
  },
  (t) => [index("rfq_items_rfq_idx").on(t.rfqId, t.position)],
).enableRLS();

export const extractionStatus = pgEnum("extraction_status", ["succeeded", "failed"]);
export const aiRunKind = pgEnum("ai_run_kind", [
  "extract", // text → structured RFQ
  "transcribe", // document → text
  "clarify", // open questions → wording for the customer
]);

/** The file an RFQ was created from, kept as evidence next to its transcription. */
export const rfqDocuments = pgTable("rfq_documents", {
  rfqId: uuid("rfq_id")
    .primaryKey()
    .references(() => rfqs.id, { onDelete: "cascade" }),
  fileName: text("file_name").notNull(),
  /** Detected from the file's bytes, not taken from the upload. */
  mimeType: text("mime_type").notNull(),
  sizeBytes: integer("size_bytes").notNull(),
  sha256: char("sha256", { length: 64 }).notNull(),
  data: bytea("data").notNull(),
  createdAt,
}).enableRLS();

/** One row per AI extraction attempt: the audit trail for cost, latency and quality. */
export const extractionRuns = pgTable(
  "extraction_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    rfqId: uuid("rfq_id")
      .notNull()
      .references(() => rfqs.id, { onDelete: "cascade" }),
    status: extractionStatus("status").notNull(),
    kind: aiRunKind("kind").notNull().default("extract"),
    model: text("model").notNull(),
    modelVersion: text("model_version"),
    promptVersion: text("prompt_version").notNull(),
    thinking: text("thinking"),
    latencyMs: integer("latency_ms"),
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),
    thinkingTokens: integer("thinking_tokens"),
    attempts: integer("attempts"),
    /** Validated model output, kept verbatim even after humans edit the RFQ. */
    output: jsonb("output"),
    error: text("error"),
    createdAt,
  },
  (t) => [index("extraction_runs_rfq_idx").on(t.rfqId, t.createdAt.desc())],
).enableRLS();

export const EMBEDDING_DIMENSIONS = 768;

/** An organization's catalogue. Products are deactivated, never deleted: quotes will refer to them. */
export const products = pgTable(
  "products",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    sku: text("sku").notNull(),
    /** Upper-cased SKU. SKUs are unique per organization, ignoring case. */
    skuKey: text("sku_key").notNull(),
    name: text("name").notNull(),
    description: text("description"),
    category: text("category"),
    unit: text("unit").notNull(),
    /** null = not known. Never filled in by AI. */
    price: numeric("price", { precision: 14, scale: 4, mode: "number" }),
    /** What one unit costs us, in the same currency as the price. null = not known. Only for roles with viewCosts. */
    cost: numeric("cost", { precision: 14, scale: 4, mode: "number" }),
    currency: char("currency", { length: 3 }),
    leadTimeDays: integer("lead_time_days"),
    active: boolean("active").notNull().default(true),
    /** Normalised text that is searched and embedded. Written by the app with every change. */
    searchText: text("search_text").notNull(),
    /** Embedding of searchText; null until computed. Compared within one organization, so no vector index yet. */
    embedding: vector("embedding", { dimensions: EMBEDDING_DIMENSIONS }),
    createdAt,
    updatedAt,
  },
  (t) => [
    uniqueIndex("products_org_sku_idx").on(t.organizationId, t.skuKey),
    index("products_search_idx").using("gin", sql`to_tsvector('english', ${t.searchText})`),
  ],
).enableRLS();

/** One row per matching attempt that used AI: the audit trail for cost, latency and quality. */
export const matchRuns = pgTable(
  "match_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    rfqId: uuid("rfq_id")
      .notNull()
      .references(() => rfqs.id, { onDelete: "cascade" }),
    model: text("model").notNull(),
    embeddingModel: text("embedding_model").notNull(),
    promptVersion: text("prompt_version").notNull(),
    itemCount: integer("item_count").notNull(),
    latencyMs: integer("latency_ms").notNull(),
    inputTokens: integer("input_tokens").notNull(),
    outputTokens: integer("output_tokens").notNull(),
    /** Set when the AI was unavailable for some items and they only got search results. */
    error: text("error"),
    createdAt,
  },
  (t) => [index("match_runs_rfq_idx").on(t.rfqId, t.createdAt.desc())],
).enableRLS();

export const matchStatus = pgEnum("match_status", [
  "suggested", // waiting for a person
  "accepted", // a person chose productId
  "no_match", // a person decided nothing in the catalogue fits
]);
export const matchOutcome = pgEnum("match_outcome", [
  "match", // one product fits
  "ambiguous", // several fit; the request doesn't say which
  "none", // nothing fits
  "unranked", // AI unavailable: search results only
]);
export const matchSource = pgEnum("match_source", ["exact_sku", "ai", "search"]);
export const matchConfidence = pgEnum("match_confidence", ["high", "medium", "low"]);

/** The suggestion for an RFQ item and the person's decision. Deleted when the item's wording changes. */
export const itemMatches = pgTable(
  "item_matches",
  {
    rfqItemId: uuid("rfq_item_id")
      .primaryKey()
      .references(() => rfqItems.id, { onDelete: "cascade" }),
    status: matchStatus("status").notNull().default("suggested"),
    /** The person's choice. null unless accepted. */
    productId: uuid("product_id").references(() => products.id),

    // What was suggested, kept after the decision to measure how often people correct it.
    // All null if a person chose a product before matching ran.
    outcome: matchOutcome("outcome"),
    source: matchSource("source"),
    suggestedProductId: uuid("suggested_product_id").references(() => products.id),
    confidence: matchConfidence("confidence"),
    reason: text("reason"),
    /** Best first. */
    candidateIds: uuid("candidate_ids").array().notNull().default(sql`'{}'::uuid[]`),

    decidedBy: uuid("decided_by"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    createdAt,
    updatedAt,
  },
  (t) => [index("item_matches_product_idx").on(t.productId)],
).enableRLS();

export const quoteVersionStatus = pgEnum("quote_version_status", [
  "draft", // editable
  "issued", // frozen: never changed again; changes go into a new version
  "pending_approval", // locked while an approver decides
  "approved", // locked; can be issued, or reopened (which drops the approval)
]);

/** The quotation for an RFQ (one per RFQ; changes become new versions). */
export const quotes = pgTable(
  "quotes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    rfqId: uuid("rfq_id")
      .notNull()
      .references(() => rfqs.id),
    /** Shown as Q-0001; unique within the organization. */
    number: integer("number").notNull(),
    createdBy: uuid("created_by").notNull(),
    createdAt,
    updatedAt,
  },
  (t) => [
    uniqueIndex("quotes_org_number_idx").on(t.organizationId, t.number),
    uniqueIndex("quotes_rfq_idx").on(t.rfqId),
    index("quotes_org_updated_idx").on(t.organizationId, t.updatedAt.desc()),
  ],
).enableRLS();

export interface PartySnapshot {
  name: string | null;
  contactName?: string | null;
  /** Customer: delivery location from the RFQ. Seller: business address. */
  address: string | null;
  /** Customer only: the linked customer record's address. */
  billingAddress?: string | null;
  email: string | null;
  phone: string | null;
  taxId?: string | null;
}

export interface ChargeRow {
  label: string;
  amount: number;
  taxRate: number;
  tax: number;
  total: number;
}

/** One version of a quote: terms, totals and the rules used to compute them. */
export const quoteVersions = pgTable(
  "quote_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    quoteId: uuid("quote_id")
      .notNull()
      .references(() => quotes.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    status: quoteVersionStatus("status").notNull().default("draft"),

    currency: char("currency", { length: 3 }).notNull(),
    /** PricingRules used for every amount in this version. */
    pricingRules: jsonb("pricing_rules").notNull(),
    /** Customer as confirmed on the RFQ when this version was created. */
    customer: jsonb("customer").$type<PartySnapshot>().notNull(),
    /** Seller details, copied from the organization when the version is issued. */
    seller: jsonb("seller").$type<PartySnapshot>(),
    /** The seller's logo when the version was issued; null before that, or if there was none. */
    logoId: uuid("logo_id").references(() => companyLogos.id),

    validUntil: date("valid_until", { mode: "string" }),
    deliveryEstimate: text("delivery_estimate"),
    paymentTerms: text("payment_terms"),
    notes: text("notes"),
    exclusions: text("exclusions"),
    charges: jsonb("charges").$type<ChargeRow[]>().notNull().default(sql`'[]'::jsonb`),

    subtotal: numeric("subtotal", { precision: 16, scale: 3, mode: "number" }).notNull().default(0),
    discountTotal: numeric("discount_total", { precision: 16, scale: 3, mode: "number" }).notNull().default(0),
    chargesTotal: numeric("charges_total", { precision: 16, scale: 3, mode: "number" }).notNull().default(0),
    taxTotal: numeric("tax_total", { precision: 16, scale: 3, mode: "number" }).notNull().default(0),
    grandTotal: numeric("grand_total", { precision: 16, scale: 3, mode: "number" }).notNull().default(0),
    unpricedLines: integer("unpriced_lines").notNull().default(0),

    /** Why this version needs approval, decided by the backend when it was submitted. */
    approvalReasons: jsonb("approval_reasons").$type<string[]>(),
    issuedAt: timestamp("issued_at", { withTimezone: true }),
    issuedBy: uuid("issued_by"),
    createdBy: uuid("created_by").notNull(),
    createdAt,
    updatedAt,
  },
  (t) => [uniqueIndex("quote_versions_quote_version_idx").on(t.quoteId, t.version)],
).enableRLS();

export const approvalAction = pgEnum("approval_action", [
  "submitted",
  "approved",
  "rejected",
  "changes_requested",
  "reopened",
]);

/** Every approval step on a quote version, with who did it and why. Never updated or deleted. */
export const quoteApprovals = pgTable(
  "quote_approvals",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    versionId: uuid("version_id")
      .notNull()
      .references(() => quoteVersions.id, { onDelete: "cascade" }),
    action: approvalAction("action").notNull(),
    comment: text("comment"),
    /** The version's grand total at that moment, so the record shows what was decided on. */
    grandTotal: numeric("grand_total", { precision: 16, scale: 3, mode: "number" }).notNull(),
    actorId: uuid("actor_id").notNull(),
    createdAt,
  },
  (t) => [index("quote_approvals_version_idx").on(t.versionId, t.createdAt)],
).enableRLS();

export const quoteLines = pgTable(
  "quote_lines",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    versionId: uuid("version_id")
      .notNull()
      .references(() => quoteVersions.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    /** The RFQ item this line answers; null for lines a person added. */
    rfqItemId: uuid("rfq_item_id").references(() => rfqItems.id, { onDelete: "set null" }),
    productId: uuid("product_id").references(() => products.id),
    // Copied from the product, so later catalogue edits don't change the quote.
    sku: text("sku"),
    description: text("description").notNull(),
    unit: text("unit").notNull(),
    quantity: numeric("quantity", { precision: 14, scale: 3, mode: "number" }).notNull(),
    /** null = not priced yet; the version can't be issued. */
    unitPrice: numeric("unit_price", { precision: 14, scale: 4, mode: "number" }),
    /** The product's cost when the draft was last saved; null = not known. Never part of the quote sent to API clients or customers. */
    unitCost: numeric("unit_cost", { precision: 14, scale: 4, mode: "number" }),
    discountPercent: numeric("discount_percent", { precision: 5, scale: 2, mode: "number" }).notNull().default(0),
    taxRate: numeric("tax_rate", { precision: 5, scale: 2, mode: "number" }).notNull().default(0),
    gross: numeric("gross", { precision: 16, scale: 3, mode: "number" }),
    discount: numeric("discount", { precision: 16, scale: 3, mode: "number" }),
    net: numeric("net", { precision: 16, scale: 3, mode: "number" }),
    tax: numeric("tax", { precision: 16, scale: 3, mode: "number" }),
    total: numeric("total", { precision: 16, scale: 3, mode: "number" }),
  },
  (t) => [index("quote_lines_version_idx").on(t.versionId, t.position)],
).enableRLS();

export const emailStatus = pgEnum("email_status", [
  "sending", // handed to the email service, no answer yet
  "sent", // the email service accepted it
  "demo", // recorded only: no email service is connected, nothing was sent
  "failed",
]);

/** Every email of a quote version to a customer, with the exact file that was attached. Never deleted. */
export const quoteEmails = pgTable(
  "quote_emails",
  {
    /** Also the idempotency key given to the email service. */
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    versionId: uuid("version_id")
      .notNull()
      .references(() => quoteVersions.id, { onDelete: "cascade" }),
    /** From the client: the same request never creates a second email. */
    requestId: uuid("request_id").notNull(),
    status: emailStatus("status").notNull().default("sending"),
    to: text("to").array().notNull(),
    cc: text("cc").array().notNull(),
    replyTo: text("reply_to"),
    subject: text("subject").notNull(),
    message: text("message").notNull(),
    fileName: text("file_name").notNull(),
    pdf: bytea("pdf").notNull(),
    pdfSha256: text("pdf_sha256").notNull(),
    provider: text("provider").notNull(),
    providerMessageId: text("provider_message_id"),
    /** Shown to users. Provider details go to the logs. */
    error: text("error"),
    attempts: integer("attempts").notNull().default(1),
    /** When the current attempt started. */
    claimedAt: timestamp("claimed_at", { withTimezone: true }).notNull().defaultNow(),
    /** Set only when status is "sent". */
    sentAt: timestamp("sent_at", { withTimezone: true }),
    sentBy: uuid("sent_by").notNull(),
    createdAt,
  },
  (t) => [
    uniqueIndex("quote_emails_request_idx").on(t.organizationId, t.requestId),
    index("quote_emails_version_idx").on(t.versionId, t.createdAt),
    check("quote_emails_sent_check", sql`(${t.status} = 'sent') = (${t.sentAt} is not null)`),
  ],
).enableRLS();

export const followUpStatus = pgEnum("follow_up_status", ["open", "done", "cancelled"]);

/** Something to do for an RFQ by a date (F17). Finished ones are kept. */
export const followUps = pgTable(
  "follow_ups",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    rfqId: uuid("rfq_id")
      .notNull()
      .references(() => rfqs.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    dueDate: date("due_date", { mode: "string" }).notNull(),
    assigneeId: uuid("assignee_id")
      .notNull()
      .references(() => memberships.userId),
    status: followUpStatus("status").notNull().default("open"),
    result: text("result"),
    /** Completed or cancelled. */
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    finishedBy: uuid("finished_by"),
    createdBy: uuid("created_by").notNull(),
    createdAt,
    updatedAt,
  },
  (t) => [
    index("follow_ups_org_due_idx").on(t.organizationId, t.status, t.dueDate, t.id),
    index("follow_ups_rfq_idx").on(t.rfqId),
    check("follow_ups_finished_check", sql`(${t.status} = 'open') = (${t.finishedAt} is null)`),
  ],
).enableRLS();

export const noteKind = pgEnum("note_kind", ["note", "call", "meeting", "message"]);

/** What was said to or by the customer about an RFQ. Never updated or deleted. */
export const rfqNotes = pgTable(
  "rfq_notes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    rfqId: uuid("rfq_id")
      .notNull()
      .references(() => rfqs.id, { onDelete: "cascade" }),
    kind: noteKind("kind").notNull(),
    body: text("body").notNull(),
    createdBy: uuid("created_by").notNull(),
    createdAt,
  },
  (t) => [index("rfq_notes_rfq_idx").on(t.rfqId, t.createdAt)],
).enableRLS();

/** Questions a person sent to the customer about an RFQ, and the answer (F10). Drafts are never stored. */
export const clarifications = pgTable(
  "clarifications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    rfqId: uuid("rfq_id")
      .notNull()
      .references(() => rfqs.id, { onDelete: "cascade" }),
    /** The RFQ's open questions this message asks, worded as they were on the RFQ. */
    questions: jsonb("questions").$type<string[]>().notNull(),
    subject: text("subject").notNull(),
    message: text("message").notNull(),
    sentBy: uuid("sent_by").notNull(),
    answer: text("answer"),
    /** Which of the questions the answer settled. */
    resolved: jsonb("resolved").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    answeredAt: timestamp("answered_at", { withTimezone: true }),
    answeredBy: uuid("answered_by"),
    createdAt,
  },
  (t) => [
    index("clarifications_rfq_idx").on(t.rfqId, t.createdAt),
    check("clarifications_answered_check", sql`(${t.answer} is null) = (${t.answeredAt} is null)`),
  ],
).enableRLS();

/**
 * Who did what, when (F20). Written in the same transaction as the change. A trigger (migration 0012)
 * refuses updates and deletes. Ids have no foreign keys, so an event outlives what it describes.
 */
export const auditEvents = pgTable(
  "audit_events",
  {
    /** Also the order and the page cursor. */
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    /** null: the system. */
    actorId: uuid("actor_id"),
    action: text("action").$type<Action>().notNull(),
    entity: text("entity").$type<Entity>().notNull(),
    entityId: uuid("entity_id").notNull(),
    rfqId: uuid("rfq_id"),
    changes: jsonb("changes").$type<Change[]>().notNull().default([]),
    details: jsonb("details").$type<Record<string, string | number | boolean | null>>().notNull().default({}),
    /** The real time, not the transaction's start, so it follows the order of the ids. */
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
  },
  (t) => [index("audit_events_org_idx").on(t.organizationId, t.id), index("audit_events_rfq_idx").on(t.rfqId, t.id), index("audit_events_created_idx").on(t.createdAt)],
).enableRLS();

/** Audit events that notifications were already made from, including those nobody needed to hear about. */
export const notifiedEvents = pgTable("notified_events", {
  eventId: bigint("event_id", { mode: "number" })
    .primaryKey()
    .references(() => auditEvents.id, { onDelete: "cascade" }),
}).enableRLS();

/** Something one person should look at (F18). Made in the background by src/notifications/deliver.ts. */
export const notifications = pgTable(
  "notifications",
  {
    /** Also the order and the page cursor. */
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    /** The only person who can see it. */
    userId: uuid("user_id")
      .notNull()
      .references(() => memberships.userId, { onDelete: "cascade" }),
    kind: text("kind").$type<NotificationKind>().notNull(),
    /** What caused it: the event, or the subject and its due date. The same cause never notifies a person twice. */
    dedupeKey: text("dedupe_key").notNull(),
    /** null: a date reminder. */
    actorId: uuid("actor_id"),
    rfqId: uuid("rfq_id")
      .notNull()
      .references(() => rfqs.id, { onDelete: "cascade" }),
    quoteId: uuid("quote_id").references(() => quotes.id, { onDelete: "cascade" }),
    followUpId: uuid("follow_up_id").references(() => followUps.id, { onDelete: "cascade" }),
    details: jsonb("details").$type<NotificationDetails>().notNull().default({}),
    readAt: timestamp("read_at", { withTimezone: true }),
    createdAt,
  },
  (t) => [
    uniqueIndex("notifications_dedupe_idx").on(t.userId, t.dedupeKey),
    index("notifications_user_idx").on(t.userId, t.id),
    index("notifications_unread_idx").on(t.userId).where(sql`${t.readAt} is null`),
  ],
).enableRLS();
