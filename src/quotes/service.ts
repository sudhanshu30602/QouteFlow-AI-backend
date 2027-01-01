import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { diff, record, type Action, type Change } from "../audit/record.js";
import type { Db } from "../db/client.js";
import {
  customers, itemMatches, memberships, organizations, products, quoteApprovals, quoteLines, quotes, quoteVersions, rfqItems, rfqs,
  type ChargeRow, type PartySnapshot,
} from "../db/schema.js";
import type { Role } from "../auth/permissions.js";
import { NotFoundError } from "../rfqs/service.js";
import { belowMinMargin, minorDigits, priceMargins, priceQuote, PricingError, pricingRules, type CostedLine, type PricingRules } from "./pricing.js";
import type {
  DraftInput, PriceInput, QuoteCostsDto, QuoteDetailDto, QuoteSummaryDto, SettingsDto, SettingsInput,
} from "./schemas.js";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Version = typeof quoteVersions.$inferSelect;
type Actor = { id: string; role: Role };

export class QuoteError extends Error {
  constructor(
    public readonly statusCode: 403 | 409 | 422,
    public readonly code:
      | "FORBIDDEN" | "NOT_CONFIRMED" | "MATCHES_UNDECIDED" | "QUOTE_EXISTS" | "SETTINGS_MISSING"
      | "NOT_EDITABLE" | "CONFLICT" | "DRAFT_EXISTS" | "INVALID_PRICE" | "UNKNOWN_REFERENCE" | "INCOMPLETE"
      | "APPROVAL_REQUIRED" | "APPROVAL_NOT_NEEDED" | "NOT_PENDING" | "OWN_SUBMISSION"
      | "NOT_SENDABLE" | "NOT_FAILED" | "RETRY_EXPIRED",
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

/** Saved together from the settings form; the logo has its own route (logo.ts). */
const settingsColumns = {
  currency: organizations.currency,
  defaultTaxRate: organizations.defaultTaxRate,
  maxDiscountPercent: organizations.maxDiscountPercent,
  minMarginPercent: organizations.minMarginPercent,
  quoteValidityDays: organizations.quoteValidityDays,
  approvalThreshold: organizations.approvalThreshold,
  legalName: organizations.legalName,
  address: organizations.address,
  email: organizations.email,
  phone: organizations.phone,
  taxId: organizations.taxId,
};

async function readSettings(db: Db | Tx, organizationId: string): Promise<SettingsDto> {
  const [row] = await db.select({ ...settingsColumns, logoId: organizations.logoId }).from(organizations).where(eq(organizations.id, organizationId));
  if (!row) throw new NotFoundError("Organization");
  return { ...row, currency: row.currency };
}

export const getSettings = (db: Db, organizationId: string) => readSettings(db, organizationId);

/** Who may call this is checked by the route (manageSettings). */
export async function updateSettings(db: Db, organizationId: string, userId: string, input: SettingsInput) {
  await db.transaction(async (tx) => {
    const [before] = await tx.select(settingsColumns).from(organizations).where(eq(organizations.id, organizationId)).for("update");
    if (!before) throw new NotFoundError("Organization");
    await tx.update(organizations).set(input).where(eq(organizations.id, organizationId));
    const changes = diff(before, input);
    if (changes.length) {
      await record(tx, { organizationId, actorId: userId, action: "settings.updated", entity: "organization", entityId: organizationId, changes });
    }
  });
  return readSettings(db, organizationId);
}

// ---------- Pricing ----------

/** Prices lines and charges, translating engine errors to API errors. Discounts above the limit are allowed but need approval. */
function price(rules: PricingRules, input: PriceInput) {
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

// ---------- Approval policy ----------

/**
 * Why a version needs approval before it can be issued; empty = it doesn't. Evaluated on the
 * backend from the saved version and the current settings, never from what the client says.
 */
export function approvalReasons(
  version: Pick<Version, "grandTotal" | "currency">,
  lines: (CostedLine & { discountPercent: number })[],
  settings: Pick<SettingsDto, "maxDiscountPercent" | "minMarginPercent" | "approvalThreshold" | "currency">,
): string[] {
  const reasons: string[] = [];
  const over = lines.flatMap((l, i) => (l.discountPercent > settings.maxDiscountPercent ? [i + 1] : []));
  const which = (numbers: number[]) => `Line${numbers.length > 1 ? "s" : ""} ${numbers.join(", ")}`;
  if (over.length) reasons.push(`${which(over)}: discount above the ${settings.maxDiscountPercent}% limit`);
  const minimum = settings.minMarginPercent ?? null;
  if (minimum !== null) {
    const digits = minorDigits(version.currency);
    const checks = lines.map((l) => belowMinMargin(digits, l, minimum));
    const low = checks.flatMap((below, i) => (below ? [i + 1] : []));
    // Otherwise changing a line's unit, or typing the item by hand, would skip the check.
    const unknown = checks.flatMap((below, i) => (below === null && lines[i]!.net !== null ? [i + 1] : []));
    // Everyone sees these reasons, so they name no cost, margin or minimum.
    if (low.length) reasons.push(`${which(low)}: margin below the minimum`);
    if (unknown.length) reasons.push(`${which(unknown)}: cost not known, so the margin can't be checked`);
  }
  if (settings.approvalThreshold !== null && version.grandTotal >= settings.approvalThreshold) {
    reasons.push(`Total is at or above the approval limit of ${version.currency} ${settings.approvalThreshold.toLocaleString("en")}`);
  }
  return reasons;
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
  const history = await db
    .select({ step: quoteApprovals, email: memberships.email })
    .from(quoteApprovals)
    .leftJoin(memberships, eq(memberships.userId, quoteApprovals.actorId))
    .where(eq(quoteApprovals.versionId, current.id))
    .orderBy(asc(quoteApprovals.createdAt));
  // Drafts show what would need approval now; locked versions show what was decided when submitted.
  const reasons =
    current.status === "draft" ? approvalReasons(current, lines, await readSettings(db, organizationId)) : (current.approvalReasons ?? []);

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
      approval: {
        reasons,
        history: history.map(({ step, email }) => ({
          action: step.action,
          comment: step.comment,
          by: email,
          byUserId: step.actorId,
          grandTotal: step.grandTotal,
          at: step.createdAt.toISOString(),
        })),
      },
      issuedAt: current.issuedAt?.toISOString() ?? null,
      createdAt: current.createdAt.toISOString(),
      updatedAt: current.updatedAt.toISOString(),
    },
    openQuestions: rfq?.missingInfo ?? [],
    createdAt: quote.createdAt.toISOString(),
  };
}

/** Kept apart from getQuote, which also feeds the customer's PDF and email. */
export async function getQuoteCosts(db: Db, organizationId: string, id: string, version?: number): Promise<QuoteCostsDto> {
  await findQuote(db, organizationId, id);
  const [v] = await db
    .select({ id: quoteVersions.id, currency: quoteVersions.currency })
    .from(quoteVersions)
    .where(and(eq(quoteVersions.quoteId, id), version === undefined ? undefined : eq(quoteVersions.version, version)))
    .orderBy(desc(quoteVersions.version))
    .limit(1);
  if (!v) throw new NotFoundError("Quote version");
  return costsOf(v.currency, await linesOf(db, v.id), await readSettings(db, organizationId));
}

function costsOf(currency: string, lines: CostedLine[], settings: SettingsDto): QuoteCostsDto {
  const digits = minorDigits(currency);
  const minimum = settings.minMarginPercent ?? null;
  const { lines: margins, totals } = priceMargins(digits, lines);
  return {
    lines: margins.map((m, i) => m && { ...m, belowMinimum: minimum !== null && belowMinMargin(digits, lines[i]!, minimum) === true }),
    totals,
    minMarginPercent: minimum,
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

/**
 * Each line's unit cost from the catalogue, never from the client: whoever saves may not be allowed to see
 * it. null if there is no product or cost, or the product is in another currency or unit than the line.
 */
async function unitCosts(db: Db | Tx, organizationId: string, currency: string, lines: PriceInput["lines"]): Promise<(number | null)[]> {
  const ids = [...new Set(lines.flatMap((l) => (l.productId ? [l.productId] : [])))];
  if (!ids.length) return lines.map(() => null);
  const rows = await db
    .select({ id: products.id, unit: products.unit, currency: products.currency, cost: products.cost })
    .from(products)
    .where(and(inArray(products.id, ids), eq(products.organizationId, organizationId)));
  const byId = new Map(rows.map((p) => [p.id, p]));
  return lines.map((l) => {
    const p = l.productId ? byId.get(l.productId) : undefined;
    return p && p.currency === currency && sameUnit(l.unit, p.unit) ? p.cost : null;
  });
}

/** Writes priced lines and totals into a version, replacing its lines. */
async function writeVersion(
  tx: Tx,
  organizationId: string,
  versionId: string,
  rules: PricingRules,
  input: PriceInput,
  extra: Partial<typeof quoteVersions.$inferInsert> = {},
) {
  const priced = price(rules, input);
  const costs = await unitCosts(tx, organizationId, rules.currency, input.lines);
  const lines: LineValues[] = input.lines.map((l, i) => ({ ...l, position: i, ...priced.lines[i], unitCost: costs[i] }));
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
export async function createQuote(db: Db, organizationId: string, userId: string, rfqId: string) {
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

    // The RFQ's own (reviewed) details come first; a linked customer record fills the gaps and
    // supplies the registered name, address and tax ID.
    const [record] = rfq.customerId ? await tx.select().from(customers).where(eq(customers.id, rfq.customerId)) : [];
    const customer: PartySnapshot = {
      name: record?.name ?? rfq.customerCompany,
      contactName: rfq.customerContactName ?? record?.contactName ?? null,
      address: rfq.deliveryLocation,
      billingAddress: record?.address ?? null,
      email: rfq.customerEmail ?? record?.email ?? null,
      phone: rfq.customerPhone ?? record?.phone ?? null,
      taxId: record?.taxId ?? null,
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
    await writeVersion(tx, organizationId, version!.id, pricingRules(settings.currency, settings.maxDiscountPercent), {
      lines,
      charges: [],
    });
    await auditQuote(tx, quote!, await latestVersion(tx, quote!.id), userId, "quote.created");
    return quote!.id;
  });
  return getQuote(db, organizationId, id);
}

const LOCKED: Record<Version["status"], string> = {
  draft: "",
  issued: "This version was issued and can't change; create a new version",
  pending_approval: "This version is waiting for approval; withdraw it to make changes",
  approved: "This version is approved; reopen it to make changes (it will need approval again)",
};

/** The latest version, locked, after checking it is the one the person was looking at and is in an allowed state. */
async function latestIn(tx: Tx, organizationId: string, id: string, updatedAt: string | null, allowed: Version["status"][]) {
  const quote = await findQuote(tx, organizationId, id);
  const version = await latestVersion(tx, id, true);
  if (!allowed.includes(version.status)) {
    const code = allowed.includes("pending_approval") && allowed.length === 1 ? "NOT_PENDING" : "NOT_EDITABLE";
    throw new QuoteError(409, code, code === "NOT_PENDING" ? "This version isn't waiting for approval" : LOCKED[version.status]);
  }
  if (updatedAt !== null && version.updatedAt.getTime() !== new Date(updatedAt).getTime()) {
    throw new QuoteError(409, "CONFLICT", "Someone else changed this quote; reload to see their changes");
  }
  return { quote, version };
}

const editableDraft = async (tx: Tx, organizationId: string, id: string, updatedAt: string) => {
  const { quote, version } = await latestIn(tx, organizationId, id, updatedAt, ["draft"]);
  return { quote, draft: version };
};

type QuoteRow = Pick<typeof quotes.$inferSelect, "id" | "rfqId" | "organizationId">;

const auditQuote = (
  tx: Tx,
  quote: QuoteRow,
  version: Pick<Version, "version" | "grandTotal" | "currency">,
  actorId: string,
  action: Extract<Action, `quote.${string}`>,
  changes: Change[] = [],
) =>
  record(tx, {
    organizationId: quote.organizationId, actorId, action, entity: "quote", entityId: quote.id, rfqId: quote.rfqId, changes,
    details: { version: version.version, total: version.grandTotal, currency: version.currency },
  });

async function recordStep(tx: Tx, quote: QuoteRow, version: Version, action: (typeof quoteApprovals.$inferInsert)["action"], actorId: string, comment: string | null = null) {
  await tx.insert(quoteApprovals).values({ versionId: version.id, action, comment, grandTotal: version.grandTotal, actorId });
  // The comment is free text, so it stays with the approval.
  await auditQuote(tx, quote, version, actorId, `quote.${action}`);
}

async function setStatus(tx: Tx, version: Version, quoteId: string, values: Partial<typeof quoteVersions.$inferInsert>) {
  await tx.update(quoteVersions).set({ ...values, updatedAt: new Date() }).where(eq(quoteVersions.id, version.id));
  await tx.update(quotes).set({ updatedAt: new Date() }).where(eq(quotes.id, quoteId));
}

/** What a quote must have before it can be approved or issued. */
async function checkComplete(tx: Tx, version: Version, settings: SettingsDto) {
  const [{ count }] = (await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(quoteLines)
    .where(eq(quoteLines.versionId, version.id))) as [{ count: number }];
  const missing: { path: string; message: string }[] = [];
  if (!count) missing.push({ path: "lines", message: "Add at least one line" });
  if (version.unpricedLines) missing.push({ path: "lines", message: `${version.unpricedLines} line(s) have no unit price` });
  if (!version.validUntil) missing.push({ path: "validUntil", message: "Set how long the quote is valid" });
  else if (version.validUntil < isoDate()) missing.push({ path: "validUntil", message: "The validity date has passed" });
  if (!version.customer.name) missing.push({ path: "customer.name", message: "The customer company is missing on the RFQ" });
  if (!settings.legalName) missing.push({ path: "seller.legalName", message: "Add your company's legal name in Settings" });
  return missing;
}

const linesOf = (tx: Tx | Db, versionId: string) =>
  tx
    .select({ discountPercent: quoteLines.discountPercent, quantity: quoteLines.quantity, unitCost: quoteLines.unitCost, net: quoteLines.net })
    .from(quoteLines)
    .where(eq(quoteLines.versionId, versionId))
    .orderBy(asc(quoteLines.position));

/** Totals for unsaved edits, computed by the same code that saves them. Saves nothing. */
export async function previewPrices(db: Db, organizationId: string, id: string, input: PriceInput, showCosts = false) {
  await findQuote(db, organizationId, id);
  const v = await latestVersion(db, id);
  const settings = await readSettings(db, organizationId);
  const priced = price(pricingRules(v.currency, settings.maxDiscountPercent), input);
  const unpriced = { gross: null, discount: null, net: null, tax: null, total: null };
  const costs = await unitCosts(db, organizationId, v.currency, input.lines);
  const lines = input.lines.map((l, i) => ({ ...l, unitCost: costs[i]!, net: priced.lines[i]?.net ?? null }));
  const reasons = approvalReasons({ grandTotal: priced.totals.grandTotal, currency: v.currency }, lines, settings);
  return {
    ...priced,
    lines: priced.lines.map((l) => l ?? unpriced),
    approvalReasons: reasons,
    costs: showCosts ? costsOf(v.currency, lines, settings) : null,
  };
}

export async function saveDraft(db: Db, organizationId: string, userId: string, id: string, input: DraftInput) {
  await db.transaction(async (tx) => {
    const { quote, draft } = await editableDraft(tx, organizationId, id, input.updatedAt);
    await checkReferences(tx, organizationId, quote.rfqId, input.lines);
    const { lines, charges, validUntil, deliveryEstimate, paymentTerms, notes, exclusions } = input;
    const terms = { validUntil, deliveryEstimate, paymentTerms, notes, exclusions };
    await writeVersion(tx, organizationId, draft.id, await rulesFor(tx, organizationId, draft.currency), { lines, charges }, terms);
    await tx.update(quotes).set({ updatedAt: new Date() }).where(eq(quotes.id, id));
    const saved = await latestVersion(tx, id);
    await auditQuote(tx, quote, saved, userId, "quote.draft_saved", diff(draft, { ...terms, grandTotal: saved.grandTotal }));
  });
  return getQuote(db, organizationId, id);
}

/**
 * Freezes the version. A draft can be issued only if it needs no approval; otherwise it must be
 * submitted and approved first. An approved version is locked, so the approval covers exactly it.
 */
export async function issueQuote(db: Db, organizationId: string, userId: string, id: string, updatedAt: string) {
  await db.transaction(async (tx) => {
    const { quote, version } = await latestIn(tx, organizationId, id, updatedAt, ["draft", "approved"]);
    const settings = await readSettings(tx, organizationId);
    const missing = await checkComplete(tx, version, settings);
    if (missing.length) throw new QuoteError(422, "INCOMPLETE", "The quote can't be issued yet", missing);
    if (version.status === "draft") {
      const reasons = approvalReasons(version, await linesOf(tx, version.id), settings);
      if (reasons.length) {
        throw new QuoteError(409, "APPROVAL_REQUIRED", "This quote needs approval before it can be issued", { reasons });
      }
    }
    const seller: PartySnapshot = {
      name: settings.legalName,
      address: settings.address,
      email: settings.email,
      phone: settings.phone,
      taxId: settings.taxId,
    };
    await setStatus(tx, version, quote.id, { status: "issued", seller, logoId: settings.logoId, issuedAt: new Date(), issuedBy: userId });
    await auditQuote(tx, quote, version, userId, "quote.issued");
  });
  return getQuote(db, organizationId, id);
}

/** Locks a complete draft and asks for approval. Refused if the policy doesn't require it. */
export async function submitForApproval(db: Db, organizationId: string, actor: Actor, id: string, updatedAt: string) {
  await db.transaction(async (tx) => {
    const { quote, draft } = await editableDraft(tx, organizationId, id, updatedAt);
    const settings = await readSettings(tx, organizationId);
    const missing = await checkComplete(tx, draft, settings);
    if (missing.length) throw new QuoteError(422, "INCOMPLETE", "Finish the quote before asking for approval", missing);
    const reasons = approvalReasons(draft, await linesOf(tx, draft.id), settings);
    if (!reasons.length) throw new QuoteError(409, "APPROVAL_NOT_NEEDED", "This quote doesn't need approval; issue it directly");
    await setStatus(tx, draft, quote.id, { status: "pending_approval", approvalReasons: reasons });
    await recordStep(tx, quote, draft, "submitted", actor.id);
  });
  return getQuote(db, organizationId, id);
}

/**
 * An approver's decision on the exact version waiting for approval. Who may decide is checked
 * by the route (approveQuotes); people can't decide on their own submission, except an owner,
 * so a one-person workspace isn't stuck.
 */
export async function decideApproval(
  db: Db,
  organizationId: string,
  actor: Actor,
  id: string,
  input: { decision: "approve" | "reject" | "request_changes"; comment: string | null; updatedAt: string },
) {
  await db.transaction(async (tx) => {
    const { quote, version } = await latestIn(tx, organizationId, id, input.updatedAt, ["pending_approval"]);
    const [submitted] = await tx
      .select({ actorId: quoteApprovals.actorId })
      .from(quoteApprovals)
      .where(and(eq(quoteApprovals.versionId, version.id), eq(quoteApprovals.action, "submitted")))
      .orderBy(desc(quoteApprovals.createdAt))
      .limit(1);
    if (submitted?.actorId === actor.id && actor.role !== "owner") {
      throw new QuoteError(403, "OWN_SUBMISSION", "Someone else has to decide on a quote you submitted");
    }
    if (input.decision === "approve") {
      await setStatus(tx, version, quote.id, { status: "approved" });
      await recordStep(tx, quote, version, "approved", actor.id, input.comment);
    } else {
      await setStatus(tx, version, quote.id, { status: "draft", approvalReasons: null });
      await recordStep(tx, quote, version, input.decision === "reject" ? "rejected" : "changes_requested", actor.id, input.comment);
    }
  });
  return getQuote(db, organizationId, id);
}

/** Back to draft: withdraws a pending request or drops an approval, so any edit is approved again. */
export async function reopenQuote(db: Db, organizationId: string, actor: Actor, id: string, updatedAt: string) {
  await db.transaction(async (tx) => {
    const { quote, version } = await latestIn(tx, organizationId, id, updatedAt, ["pending_approval", "approved"]);
    await setStatus(tx, version, quote.id, { status: "draft", approvalReasons: null });
    await recordStep(tx, quote, version, "reopened", actor.id);
  });
  return getQuote(db, organizationId, id);
}

/** Versions waiting for a decision, oldest first. Closed RFQs are left out: nothing can be decided on them. */
export async function listPendingApprovals(db: Db, organizationId: string) {
  const rows = await db
    .select({ quote: quotes, v: quoteVersions })
    .from(quoteVersions)
    .innerJoin(quotes, eq(quotes.id, quoteVersions.quoteId))
    .innerJoin(rfqs, eq(rfqs.id, quotes.rfqId))
    .where(and(eq(quotes.organizationId, organizationId), eq(quoteVersions.status, "pending_approval"), isNull(rfqs.outcome)))
    .orderBy(asc(quoteVersions.updatedAt))
    .limit(200);
  const items = [];
  for (const { quote, v } of rows) {
    const [submitted] = await db
      .select({ at: quoteApprovals.createdAt, by: memberships.email, byUserId: quoteApprovals.actorId })
      .from(quoteApprovals)
      .leftJoin(memberships, eq(memberships.userId, quoteApprovals.actorId))
      .where(and(eq(quoteApprovals.versionId, v.id), eq(quoteApprovals.action, "submitted")))
      .orderBy(desc(quoteApprovals.createdAt))
      .limit(1);
    items.push({
      quoteId: quote.id,
      number: formatQuoteNumber(quote.number),
      customerCompany: v.customer.name,
      version: v.version,
      currency: v.currency,
      grandTotal: v.grandTotal,
      reasons: v.approvalReasons ?? [],
      submittedAt: (submitted?.at ?? v.updatedAt).toISOString(),
      submittedBy: submitted?.by ?? null,
      submittedByUserId: submitted?.byUserId ?? null,
    });
  }
  return { items };
}

/** Starts a new draft version as a copy of the latest issued one. */
export async function reviseQuote(db: Db, organizationId: string, userId: string, id: string) {
  await db.transaction(async (tx) => {
    const quote = await findQuote(tx, organizationId, id);
    const last = await latestVersion(tx, id, true);
    if (last.status !== "issued") {
      throw new QuoteError(409, "DRAFT_EXISTS", `Version ${last.version} isn't issued yet; finish it first`);
    }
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
          unitCost: l.unitCost,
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
    await auditQuote(tx, quote, next!, userId, "quote.version_created");
  });
  return getQuote(db, organizationId, id);
}
