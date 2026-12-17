import { sql } from "drizzle-orm";
import {
  boolean,
  char,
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
} from "drizzle-orm/pg-core";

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

export const organizations = pgTable("organizations", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  createdAt,
}).enableRLS();

/** The full role list from the product spec arrives with role management (F03). */
export const memberRole = pgEnum("member_role", ["owner", "member"]);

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
    createdAt,
  },
  (t) => [index("memberships_org_idx").on(t.organizationId)],
).enableRLS();

export const rfqStatus = pgEnum("rfq_status", [
  "extracting", // created, AI extraction in progress
  "extracted", // AI output stored, awaiting human review
  "extraction_failed",
  "reviewed", // a human confirmed the fields
]);

export const rfqs = pgTable(
  "rfqs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    status: rfqStatus("status").notNull().default("extracting"),
    sourceText: text("source_text").notNull(),

    // Customer as written in the RFQ. Linking to a customers table (with
    // de-duplication) comes later; a snapshot keeps the original evidence.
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

    createdAt,
    updatedAt,
  },
  (t) => [index("rfqs_org_created_idx").on(t.organizationId, t.createdAt.desc())],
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

/** One row per AI extraction attempt: the audit trail for cost, latency and quality. */
export const extractionRuns = pgTable(
  "extraction_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    rfqId: uuid("rfq_id")
      .notNull()
      .references(() => rfqs.id, { onDelete: "cascade" }),
    status: extractionStatus("status").notNull(),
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
