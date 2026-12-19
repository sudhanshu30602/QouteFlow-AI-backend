import { z } from "zod";
import { text } from "../rfqs/schemas.js";

/** API contract for organization settings and quotes. */

const percent = (label: string) =>
  z
    .number()
    .min(0, `${label} can't be negative`)
    .max(100, `${label} can't be more than 100%`)
    .refine((n) => Number(n.toFixed(2)) === n, `${label} can have at most 2 decimals`);

const email = z
  .string()
  .trim()
  .max(200)
  .transform((s) => s || null)
  .pipe(z.email("Email is not valid").nullable())
  .nullable();

export const Settings = z.object({
  currency: z.string().nullable().describe("Currency of new quotes, e.g. INR. Quotes can't be created until it is set"),
  defaultTaxRate: z.number().describe("Tax % filled in on new quote lines; can be changed on each line"),
  maxDiscountPercent: z.number().describe("Members may give line discounts up to this %. Owners may give more"),
  quoteValidityDays: z.number().int().describe("New quotes are valid for this many days"),
  legalName: z.string().nullable().describe("Seller name printed on quotes; required to issue one"),
  address: z.string().nullable(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  taxId: z.string().nullable().describe("e.g. GSTIN or VAT number"),
});

export const SettingsBody = z.object({
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/, "Currency must be a 3-letter code such as INR")
    .refine((c) => Intl.supportedValuesOf("currency").includes(c), "Unknown currency")
    .nullable(),
  defaultTaxRate: percent("Default tax rate"),
  maxDiscountPercent: percent("Maximum discount"),
  quoteValidityDays: z.number().int("Validity must be whole days").min(1, "Validity must be at least 1 day").max(365),
  legalName: text("Legal name", 200),
  address: text("Address", 1000),
  email,
  phone: text("Phone", 50),
  taxId: text("Tax ID", 50),
});

const Party = z.object({
  name: z.string().nullable(),
  contactName: z.string().nullable().optional(),
  address: z.string().nullable(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  taxId: z.string().nullable().optional(),
});

const Amounts = {
  gross: z.number().nullable(),
  discount: z.number().nullable(),
  net: z.number().nullable(),
  tax: z.number().nullable(),
  total: z.number().nullable().describe("net + tax; null while the line has no unit price"),
};

export const QuoteLine = z.object({
  id: z.uuid(),
  rfqItemId: z.uuid().nullable().describe("The RFQ item this line answers; null if a person added it"),
  productId: z.uuid().nullable(),
  sku: z.string().nullable(),
  description: z.string(),
  unit: z.string(),
  quantity: z.number(),
  unitPrice: z.number().nullable().describe("null = not priced yet"),
  discountPercent: z.number(),
  taxRate: z.number(),
  ...Amounts,
});

export const Charge = z.object({
  label: z.string(),
  amount: z.number(),
  taxRate: z.number(),
  tax: z.number(),
  total: z.number(),
});

export const Totals = z.object({
  subtotal: z.number().describe("Sum of line net amounts (after discounts, before tax)"),
  discountTotal: z.number(),
  chargesTotal: z.number(),
  taxTotal: z.number(),
  grandTotal: z.number(),
  unpricedLines: z.number().int().describe("Lines without a unit price; left out of the totals"),
});

export const PricingRules = z.object({
  version: z.string(),
  currency: z.string(),
  minorDigits: z.number().int().describe("Amounts are rounded to this many decimals"),
  rounding: z.string(),
  maxDiscountPercent: z.number(),
});

export const QuoteVersion = z.object({
  version: z.number().int(),
  status: z.enum(["draft", "issued"]).describe("issued versions never change; edits go into a new version"),
  currency: z.string(),
  pricingRules: PricingRules,
  customer: Party,
  seller: Party.nullable().describe("Copied from the organization settings when issued; null while draft"),
  validUntil: z.string().nullable().describe("YYYY-MM-DD"),
  deliveryEstimate: z.string().nullable(),
  paymentTerms: z.string().nullable(),
  notes: z.string().nullable(),
  exclusions: z.string().nullable(),
  lines: z.array(QuoteLine),
  charges: z.array(Charge),
  totals: Totals,
  issuedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const QuoteDetail = z.object({
  id: z.uuid(),
  number: z.string().describe("e.g. Q-0007"),
  rfqId: z.uuid(),
  versions: z.array(
    z.object({ version: z.number().int(), status: z.enum(["draft", "issued"]), grandTotal: z.number(), issuedAt: z.string().nullable() }),
  ),
  current: QuoteVersion.describe("The version asked for, or the latest"),
  openQuestions: z.array(z.string()).describe("The RFQ's unanswered questions for the customer, shown as a reminder"),
  createdAt: z.string(),
});

export const QuoteSummary = z.object({
  id: z.uuid(),
  number: z.string(),
  rfqId: z.uuid(),
  customerCompany: z.string().nullable(),
  version: z.number().int(),
  status: z.enum(["draft", "issued"]),
  currency: z.string(),
  grandTotal: z.number(),
  updatedAt: z.string(),
});

export const QuoteList = z.object({ items: z.array(QuoteSummary) });

export const QuoteIdParams = z.object({ id: z.uuid() });
export const QuoteQuery = z.object({
  version: z.coerce.number().int().min(1).optional().describe("Defaults to the latest version"),
});
export const QuoteListQuery = z.object({ rfqId: z.uuid().optional() });
export const VersionParams = z.object({ id: z.uuid(), version: z.coerce.number().int().min(1) });

const LineBody = z.object({
  rfqItemId: z.uuid().nullable(),
  productId: z.uuid().nullable(),
  sku: text("SKU", 100),
  description: z.string().trim().min(1, "Description is missing").max(2000),
  unit: z.string().trim().min(1, "Unit is missing").max(50),
  quantity: z.number(),
  unitPrice: z.number().nullable(),
  discountPercent: z.number(),
  taxRate: z.number(),
});

const ChargeBody = z.object({
  label: z.string().trim().min(1, "Charge name is missing").max(100),
  amount: z.number(),
  taxRate: z.number(),
});

/** Number checks (decimals, ranges) happen in the pricing engine so messages carry the line. */
export const PriceBody = z.object({
  lines: z.array(LineBody).max(500),
  charges: z.array(ChargeBody).max(20),
});

export const DraftBody = PriceBody.extend({
  updatedAt: z.iso.datetime().describe("updatedAt of the draft being edited; 409 if it changed since"),
  validUntil: z.iso.date("Validity date must be YYYY-MM-DD").nullable(),
  deliveryEstimate: text("Delivery estimate", 200),
  paymentTerms: text("Payment terms", 500),
  notes: text("Notes", 4000),
  exclusions: text("Exclusions", 4000),
});

export const IssueBody = z.object({
  updatedAt: z.iso.datetime().describe("updatedAt of the draft being issued; 409 if it changed since"),
});

export const PricePreview = z.object({
  lines: z.array(z.object(Amounts)),
  charges: z.array(z.object({ tax: z.number(), total: z.number() })),
  totals: Totals,
});

export type SettingsDto = z.infer<typeof Settings>;
export type SettingsInput = z.infer<typeof SettingsBody>;
export type QuoteDetailDto = z.infer<typeof QuoteDetail>;
export type QuoteSummaryDto = z.infer<typeof QuoteSummary>;
export type DraftInput = z.infer<typeof DraftBody>;
export type PriceInput = z.infer<typeof PriceBody>;
