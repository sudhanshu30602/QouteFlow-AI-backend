import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "../db/client.js";
import {
  itemMatches, organizations, products, quoteLines, quotes, quoteVersions, rfqItems, rfqs,
  type ChargeRow, type PartySnapshot,
} from "../db/schema.js";
import { NotFoundError } from "../rfqs/service.js";
import { priceQuote, PricingError, pricingRules, type PricingRules } from "./pricing.js";
import type {
  DraftInput, PriceInput, QuoteDetailDto, QuoteSummaryDto, SettingsDto, SettingsInput,
} from "./schemas.js";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Role = "owner" | "member";

export class QuoteError extends Error {
  constructor(
    public readonly statusCode: 403 | 409 | 422,
    public readonly code:
      | "FORBIDDEN" | "NOT_CONFIRMED" | "MATCHES_UNDECIDED" | "QUOTE_EXISTS" | "SETTINGS_MISSING"
      | "NOT_EDITABLE" | "CONFLICT" | "DRAFT_EXISTS" | "INVALID_PRICE" | "DISCOUNT_NOT_ALLOWED"
      | "UNKNOWN_REFERENCE" | "INCOMPLETE",
    message: string,
    public readonly details?: { path: string; message: string }[] | Record<string, unknown>,
  ) {
    super(message);
    this.name = "QuoteError";
  }
}

export const formatQuoteNumber = (n: number) => `Q-${String(n).padStart(4, "0")}`;

/** Today in UTC as YYYY-MM-DD, plus `days`. */
const isoDate = (days = 0) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

// ---------- Settings ----------

const settingsColumns = {
  currency: organizations.currency,
  defaultTaxRate: organizations.defaultTaxRate,
  maxDiscountPercent: organizations.maxDiscountPercent,
  quoteValidityDays: organizations.quoteValidityDays,
  legalName: organizations.legalName,
  address: organizations.address,
  email: organizations.email,
  phone: organizations.phone,
  taxId: organizations.taxId,
};

async function readSettings(db: Db | Tx, organizationId: string): Promise<SettingsDto> {
  const [row] = await db.select(settingsColumns).from(organizations).where(eq(organizations.id, organizationId));
  if (!row) throw new NotFoundError("Organization");
  return { ...row, currency: row.currency };
}

export const getSettings = (db: Db, organizationId: string) => readSettings(db, organizationId);

export async function updateSettings(db: Db, organizationId: string, role: Role, input: SettingsInput) {
  if (role !== "owner") throw new QuoteError(403, "FORBIDDEN", "Only the workspace owner can change settings");
  await db.update(organizations).set(input).where(eq(organizations.id, organizationId));
  return readSettings(db, organizationId);
}

// ---------- Pricing ----------

/** Prices lines and charges, translating engine errors to API errors and enforcing the discount limit. */
function price(rules: PricingRules, role: Role, input: PriceInput) {
  input.lines.forEach((line, i) => {
    if (role !== "owner" && line.discountPercent > rules.maxDiscountPercent) {
      throw new QuoteError(
        422,
        "DISCOUNT_NOT_ALLOWED",
        `Line ${i + 1}: discounts above ${rules.maxDiscountPercent}% need the workspace owner`,
        [{ path: `lines.${i}.discountPercent`, message: `At most ${rules.maxDiscountPercent}%` }],
      );
    }
  });
  try {
    return priceQuote(rules, input.lines, input.charges);
  } catch (err) {
    if (!(err instanceof PricingError)) throw err;
    const line = /^lines\.(\d+)/.exec(err.path ?? "")?.[1];
    const charge = /^charges\.(\d+)/.exec(err.path ?? "")?.[1];
    const where = line ? `Line ${Number(line) + 1}: ` : charge ? `Charge ${Number(charge) + 1}: ` : "";
    throw new QuoteError(422, "INVALID_PRICE", where + err.message, err.path ? [{ path: err.path, message: err.message }] : undefined);
  }
}

/** Current rules: the version keeps its currency, the discount limit follows the settings. */
async function rulesFor(db: Db | Tx, organizationId: string, currency: string) {
  const s = await readSettings(db, organizationId);
  return pricingRules(currency, s.maxDiscountPercent);
}

// ---------- Reading ----------

async function findQuote(db: Db | Tx, organizationId: string, id: string) {
  const [quote] = await db
    .select()
    .from(quotes)
    .where(and(eq(quotes.id, id), eq(quotes.organizationId, organizationId)));
  if (!quote) throw new NotFoundError("Quote");
  return quote;
}

async function latestVersion(db: Db | Tx, quoteId: string, lock = false) {
  const query = db
    .select()
    .from(quoteVersions)
    .where(eq(quoteVersions.quoteId, quoteId))
    .orderBy(desc(quoteVersions.version))
    .limit(1);
  const [v] = await (lock ? query.for("update") : query);
  return v!;
}

export async function getQuote(db: Db, organizationId: string, id: string, version?: number): Promise<QuoteDetailDto> {
  const quote = await findQuote(db, organizationId, id);
  const versions = await db
    .select()
    .from(quoteVersions)
    .where(eq(quoteVersions.quoteId, id))
    .orderBy(asc(quoteVersions.version));
  const current = version === undefined ? versions.at(-1) : versions.find((v) => v.version === version);
  if (!current) throw new NotFoundError("Quote version");
  const lines = await db
    .select()
    .from(quoteLines)
    .where(eq(quoteLines.versionId, current.id))
    .orderBy(asc(quoteLines.position));
  const [rfq] = await db.select({ missingInfo: rfqs.missingInfo }).from(rfqs).where(eq(rfqs.id, quote.rfqId));

  return {
    id: quote.id,
    number: formatQuoteNumber(quote.number),
    rfqId: quote.rfqId,
    versions: versions.map((v) => ({
      version: v.version,
      status: v.status,
      grandTotal: v.grandTotal,
      issuedAt: v.issuedAt?.toISOString() ?? null,
    })),
    current: {
      version: current.version,
      status: current.status,
      currency: current.currency,
      pricingRules: current.pricingRules as PricingRules,
      customer: current.customer,
      seller: current.seller,
      validUntil: current.validUntil,
      deliveryEstimate: current.deliveryEstimate,
      paymentTerms: current.paymentTerms,
      notes: current.notes,
      exclusions: current.exclusions,
      lines: lines.map((l) => ({
        id: l.id,
        rfqItemId: l.rfqItemId,
        productId: l.productId,
        sku: l.sku,
        description: l.description,
        unit: l.unit,
        quantity: l.quantity,
        unitPrice: l.unitPrice,
        discountPercent: l.discountPercent,
        taxRate: l.taxRate,
        gross: l.gross,
        discount: l.discount,
        net: l.net,
        tax: l.tax,
        total: l.total,
      })),
      charges: current.charges,
      totals: {
        subtotal: current.subtotal,
        discountTotal: current.discountTotal,
        chargesTotal: current.chargesTotal,
        taxTotal: current.taxTotal,
        grandTotal: current.grandTotal,
        unpricedLines: current.unpricedLines,
      },
      issuedAt: current.issuedAt?.toISOString() ?? null,
      createdAt: current.createdAt.toISOString(),
      updatedAt: current.updatedAt.toISOString(),
    },
    openQuestions: rfq?.missingInfo ?? [],
    createdAt: quote.createdAt.toISOString(),
  };
}

export async function listQuotes(db: Db, organizationId: string, rfqId?: string): Promise<{ items: QuoteSummaryDto[] }> {
  // Latest version of each quote.
  const latest = db
    .select({ quoteId: quoteVersions.quoteId, version: sql<number>`max(${quoteVersions.version})`.as("max_version") })
    .from(quoteVersions)
    .groupBy(quoteVersions.quoteId)
    .as("latest");
  const rows = await db
    .select({ quote: quotes, v: quoteVersions })
    .from(quotes)
    .innerJoin(latest, eq(latest.quoteId, quotes.id))
    .innerJoin(quoteVersions, and(eq(quoteVersions.quoteId, quotes.id), eq(quoteVersions.version, latest.version)))
    .where(and(eq(quotes.organizationId, organizationId), rfqId ? eq(quotes.rfqId, rfqId) : undefined))
    .orderBy(desc(quotes.updatedAt))
    .limit(200);
  return {
    items: rows.map(({ quote, v }) => ({
      id: quote.id,
      number: formatQuoteNumber(quote.number),
      rfqId: quote.rfqId,
      customerCompany: v.customer.name,
      version: v.version,
      status: v.status,
      currency: v.currency,
      grandTotal: v.grandTotal,
      updatedAt: quote.updatedAt.toISOString(),
    })),
  };
}

// ---------- Writing ----------

type LineValues = Omit<typeof quoteLines.$inferInsert, "versionId">;

/** Writes priced lines and totals into a version, replacing its lines. */
async function writeVersion(
  tx: Tx,
  versionId: string,
  rules: PricingRules,
  role: Role,
  input: PriceInput,
  extra: Partial<typeof quoteVersions.$inferInsert> = {},
) {
  const priced = price(rules, role, input);
  const lines: LineValues[] = input.lines.map((l, i) => ({ ...l, position: i, ...priced.lines[i] }));
  const charges: ChargeRow[] = input.charges.map((c, i) => ({ ...c, ...priced.charges[i]! }));
  await tx.delete(quoteLines).where(eq(quoteLines.versionId, versionId));
  if (lines.length) await tx.insert(quoteLines).values(lines.map((l) => ({ ...l, versionId })));
  await tx
    .update(quoteVersions)
    .set({ ...extra, pricingRules: rules, charges, ...priced.totals, updatedAt: new Date() })
    .where(eq(quoteVersions.id, versionId));
}

/** Product and RFQ item references must belong to this organization and RFQ. */
async function checkReferences(tx: Tx, organizationId: string, rfqId: string, lines: PriceInput["lines"]) {
  const productIds = [...new Set(lines.flatMap((l) => (l.productId ? [l.productId] : [])))];
  const itemIds = [...new Set(lines.flatMap((l) => (l.rfqItemId ? [l.rfqItemId] : [])))];
  if (productIds.length) {
    const found = await tx
      .select({ id: products.id })
      .from(products)
      .where(and(inArray(products.id, productIds), eq(products.organizationId, organizationId)));
    if (found.length !== productIds.length) throw new QuoteError(422, "UNKNOWN_REFERENCE", "A line refers to an unknown product");
  }
  if (itemIds.length) {
    const found = await tx
      .select({ id: rfqItems.id })
      .from(rfqItems)
      .where(and(inArray(rfqItems.id, itemIds), eq(rfqItems.rfqId, rfqId)));
    if (found.length !== itemIds.length) throw new QuoteError(422, "UNKNOWN_REFERENCE", "A line refers to an item of another RFQ");
  }
}

const sameUnit = (a: string | null, b: string) => (a ?? "").trim().toLowerCase() === b.trim().toLowerCase();

/**
 * Creates the quote for a confirmed RFQ whose items all have a decision. Lines come from the
 * chosen products; catalogue prices are filled in only when currency and unit match the quote,
 * so a person checks every other price.
 */
export async function createQuote(db: Db, organizationId: string, userId: string, role: Role, rfqId: string) {
  const id = await db.transaction(async (tx) => {
    const [rfq] = await tx
      .select()
      .from(rfqs)
      .where(and(eq(rfqs.id, rfqId), eq(rfqs.organizationId, organizationId)))
      .for("update");
    if (!rfq) throw new NotFoundError("RFQ");
    if (rfq.status !== "reviewed") throw new QuoteError(409, "NOT_CONFIRMED", "Confirm the RFQ details first");

    const [existing] = await tx.select({ id: quotes.id }).from(quotes).where(eq(quotes.rfqId, rfqId));
    if (existing) throw new QuoteError(409, "QUOTE_EXISTS", "This RFQ already has a quote", { quoteId: existing.id });

    const items = await tx
      .select({ item: rfqItems, match: itemMatches, product: products })
      .from(rfqItems)
      .leftJoin(itemMatches, eq(itemMatches.rfqItemId, rfqItems.id))
      .leftJoin(products, eq(products.id, itemMatches.productId))
      .where(eq(rfqItems.rfqId, rfqId))
      .orderBy(asc(rfqItems.position));
    const undecided = items.filter(({ match }) => match?.status !== "accepted" && match?.status !== "no_match").length;
    if (undecided) {
      throw new QuoteError(409, "MATCHES_UNDECIDED", `Choose a product (or "nothing fits") for ${undecided} more item(s) first`);
    }

    const settings = await readSettings(tx, organizationId);
    if (!settings.currency) {
      throw new QuoteError(422, "SETTINGS_MISSING", "Set the workspace currency in Settings before creating quotes");
    }

    const [org] = await tx
      .update(organizations)
      .set({ nextQuoteNumber: sql`${organizations.nextQuoteNumber} + 1` })
      .where(eq(organizations.id, organizationId))
      .returning({ number: sql<number>`${organizations.nextQuoteNumber} - 1` });
    const [quote] = await tx.insert(quotes).values({ organizationId, rfqId, number: org!.number, createdBy: userId }).returning();

    const customer: PartySnapshot = {
      name: rfq.customerCompany,
      contactName: rfq.customerContactName,
      address: rfq.deliveryLocation,
      email: rfq.customerEmail,
      phone: rfq.customerPhone,
    };
    const leadTimes = items.flatMap(({ product }) => (product?.leadTimeDays != null ? [product.leadTimeDays] : []));
    const [version] = await tx
      .insert(quoteVersions)
      .values({
        quoteId: quote!.id,
        version: 1,
        currency: settings.currency,
        pricingRules: {},
        customer,
        validUntil: isoDate(settings.quoteValidityDays),
        deliveryEstimate: leadTimes.length ? `${Math.max(...leadTimes)} days from order` : null,
        paymentTerms: rfq.paymentTerms,
        createdBy: userId,
      })
      .returning();

    const lines = items.map(({ item, product }) => {
      const unit = product?.unit ?? item.unit ?? "pcs";
      const priceFits = product && product.currency === settings.currency && sameUnit(item.unit, product.unit);
      return {
        rfqItemId: item.id,
        productId: product?.id ?? null,
        sku: product?.sku ?? null,
        description: product?.name ?? item.description,
        unit,
        quantity: item.quantity!,
        unitPrice: priceFits ? product.price : null,
        discountPercent: 0,
        taxRate: settings.defaultTaxRate,
      };
    });
    await writeVersion(tx, version!.id, pricingRules(settings.currency, settings.maxDiscountPercent), role, {
      lines,
      charges: [],
    });
    return quote!.id;
  });
  return getQuote(db, organizationId, id);
}

/** The latest version, locked, after checking it is the draft the person was editing. */
async function editableDraft(tx: Tx, organizationId: string, id: string, updatedAt: string) {
  const quote = await findQuote(tx, organizationId, id);
  const draft = await latestVersion(tx, id, true);
  if (draft.status !== "draft") {
    throw new QuoteError(409, "NOT_EDITABLE", "This version was issued and can't change; create a new version");
  }
  if (draft.updatedAt.getTime() !== new Date(updatedAt).getTime()) {
    throw new QuoteError(409, "CONFLICT", "Someone else changed this quote; reload to see their changes");
  }
  return { quote, draft };
}

/** Totals for unsaved edits, computed by the same code that saves them. Saves nothing. */
export async function previewPrices(db: Db, organizationId: string, role: Role, id: string, input: PriceInput) {
  await findQuote(db, organizationId, id);
  const v = await latestVersion(db, id);
  const priced = price(await rulesFor(db, organizationId, v.currency), role, input);
  const unpriced = { gross: null, discount: null, net: null, tax: null, total: null };
  return { ...priced, lines: priced.lines.map((l) => l ?? unpriced) };
}

export async function saveDraft(db: Db, organizationId: string, role: Role, id: string, input: DraftInput) {
  await db.transaction(async (tx) => {
    const { quote, draft } = await editableDraft(tx, organizationId, id, input.updatedAt);
    await checkReferences(tx, organizationId, quote.rfqId, input.lines);
    const { lines, charges, validUntil, deliveryEstimate, paymentTerms, notes, exclusions } = input;
    const terms = { validUntil, deliveryEstimate, paymentTerms, notes, exclusions };
    await writeVersion(tx, draft.id, await rulesFor(tx, organizationId, draft.currency), role, { lines, charges }, terms);
    await tx.update(quotes).set({ updatedAt: new Date() }).where(eq(quotes.id, id));
  });
  return getQuote(db, organizationId, id);
}

/** Freezes the draft. Everything a customer-facing quote needs must be present. */
export async function issueQuote(db: Db, organizationId: string, userId: string, id: string, updatedAt: string) {
  await db.transaction(async (tx) => {
    const { draft } = await editableDraft(tx, organizationId, id, updatedAt);
    const settings = await readSettings(tx, organizationId);
    const [{ count }] = (await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(quoteLines)
      .where(eq(quoteLines.versionId, draft.id))) as [{ count: number }];

    const missing: { path: string; message: string }[] = [];
    if (!count) missing.push({ path: "lines", message: "Add at least one line" });
    if (draft.unpricedLines) missing.push({ path: "lines", message: `${draft.unpricedLines} line(s) have no unit price` });
    if (!draft.validUntil) missing.push({ path: "validUntil", message: "Set how long the quote is valid" });
    else if (draft.validUntil < isoDate()) missing.push({ path: "validUntil", message: "The validity date has passed" });
    if (!draft.customer.name) missing.push({ path: "customer.name", message: "The customer company is missing on the RFQ" });
    if (!settings.legalName) missing.push({ path: "seller.legalName", message: "Add your company's legal name in Settings" });
    if (missing.length) throw new QuoteError(422, "INCOMPLETE", "The quote can't be issued yet", missing);

    const seller: PartySnapshot = {
      name: settings.legalName,
      address: settings.address,
      email: settings.email,
      phone: settings.phone,
      taxId: settings.taxId,
    };
    await tx
      .update(quoteVersions)
      .set({ status: "issued", seller, issuedAt: new Date(), issuedBy: userId, updatedAt: new Date() })
      .where(eq(quoteVersions.id, draft.id));
    await tx.update(quotes).set({ updatedAt: new Date() }).where(eq(quotes.id, id));
  });
  return getQuote(db, organizationId, id);
}

/** Starts a new draft version as a copy of the latest issued one. */
export async function reviseQuote(db: Db, organizationId: string, userId: string, id: string) {
  await db.transaction(async (tx) => {
    await findQuote(tx, organizationId, id);
    const last = await latestVersion(tx, id, true);
    if (last.status === "draft") throw new QuoteError(409, "DRAFT_EXISTS", "Version " + last.version + " is still a draft");
    const lines = await tx.select().from(quoteLines).where(eq(quoteLines.versionId, last.id)).orderBy(asc(quoteLines.position));
    const [next] = await tx
      .insert(quoteVersions)
      .values({
        quoteId: last.quoteId,
        version: last.version + 1,
        currency: last.currency,
        pricingRules: last.pricingRules,
        customer: last.customer,
        validUntil: last.validUntil,
        deliveryEstimate: last.deliveryEstimate,
        paymentTerms: last.paymentTerms,
        notes: last.notes,
        exclusions: last.exclusions,
        charges: last.charges,
        subtotal: last.subtotal,
        discountTotal: last.discountTotal,
        chargesTotal: last.chargesTotal,
        taxTotal: last.taxTotal,
        grandTotal: last.grandTotal,
        unpricedLines: last.unpricedLines,
        createdBy: userId,
      })
      .returning();
    if (lines.length) {
      await tx.insert(quoteLines).values(
        lines.map((l) => ({
          versionId: next!.id,
          position: l.position,
          rfqItemId: l.rfqItemId,
          productId: l.productId,
          sku: l.sku,
          description: l.description,
          unit: l.unit,
          quantity: l.quantity,
          unitPrice: l.unitPrice,
          discountPercent: l.discountPercent,
          taxRate: l.taxRate,
          gross: l.gross,
          discount: l.discount,
          net: l.net,
          tax: l.tax,
          total: l.total,
        })),
      );
    }
    await tx.update(quotes).set({ updatedAt: new Date() }).where(eq(quotes.id, id));
  });
  return getQuote(db, organizationId, id);
}
