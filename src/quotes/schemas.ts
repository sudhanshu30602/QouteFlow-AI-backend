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
  maxDiscountPercent: z.number().describe("Line discounts above this % need approval before the quote can be issued"),
  minMarginPercent: z
    .number()
    .nullable()
    .optional()
    .describe("Lines with a margin below this % need approval; null = not checked. Missing if your role can't see costs"),
  quoteValidityDays: z.number().int().describe("New quotes are valid for this many days"),
  approvalThreshold: z.number().nullable().describe("Quotes with a grand total at or above this need approval; null = no value limit"),
  legalName: z.string().nullable().describe("Seller name printed on quotes; required to issue one"),
  address: z.string().nullable(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  taxId: z.string().nullable().describe("e.g. GSTIN or VAT number"),
  logoId: z.uuid().nullable().describe("Changes with the logo; the picture is at /v1/settings/logo. null = no logo"),
});

export const LogoBody = z.object({
  data: z
    .base64("The logo must be base64-encoded")
    .max(2_900_000, "The logo is larger than 2 MB")
    .nullable()
    .describe("The image, base64-encoded: PNG, JPEG or WebP up to 2 MB. null removes the logo"),
});

export const SettingsBody = z.object({
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/, "Currency must be a 3-letter code such as INR")
    .refine((c) => Intl.supportedValuesOf("currency").includes(c), "Unknown currency")
    .nullable(),
  defaultTaxRate: percent("Default tax rate"),
  maxDiscountPercent: percent("Maximum discount"),
  minMarginPercent: percent("Minimum margin").nullable().optional().describe("Left out: stays as it is"),
  quoteValidityDays: z.number().int("Validity must be whole days").min(1, "Validity must be at least 1 day").max(365),
  approvalThreshold: z
    .number()
    .positive("Approval limit must be more than 0")
    .max(1e12, "Approval limit is too large")
    .refine((n) => Number(n.toFixed(3)) === n, "Approval limit can have at most 3 decimals")
    .nullable(),
  legalName: text("Legal name", 200),
  address: text("Address", 1000),
  email,
  phone: text("Phone", 50),
  taxId: text("Tax ID", 50),
});

const Party = z.object({
  name: z.string().nullable(),
  contactName: z.string().nullable().optional(),
  address: z.string().nullable().describe("Customer: delivery location. Seller: business address"),
  billingAddress: z.string().nullable().optional().describe("Customer only: address of the linked customer record"),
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

export const VersionStatus = z
  .enum(["draft", "pending_approval", "approved", "issued"])
  .describe("Only drafts can be edited. issued versions never change; edits go into a new version");

export const ApprovalStep = z.object({
  action: z.enum(["submitted", "approved", "rejected", "changes_requested", "reopened"]),
  comment: z.string().nullable(),
  by: z.string().nullable().describe("Email of the person"),
  byUserId: z.uuid(),
  grandTotal: z.number().describe("The version's total at that moment"),
  at: z.string(),
});

export const QuoteVersion = z.object({
  version: z.number().int(),
  status: VersionStatus,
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
  approval: z.object({
    reasons: z
      .array(z.string())
      .describe("Why approval is needed; empty = not needed. For drafts, evaluated now; otherwise as decided at submission"),
    history: z.array(ApprovalStep),
  }),
  issuedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const QuoteDetail = z.object({
  id: z.uuid(),
  number: z.string().describe("e.g. Q-0007"),
  rfqId: z.uuid(),
  versions: z.array(
    z.object({ version: z.number().int(), status: VersionStatus, grandTotal: z.number(), issuedAt: z.string().nullable() }),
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
  status: VersionStatus,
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

const LineMargin = z.object({
  unitCost: z.number(),
  cost: z.number(),
  margin: z.number().describe("net - cost, before tax"),
  marginPercent: z.number().nullable().describe("margin / net; null when net is 0"),
  belowMinimum: z.boolean(),
});

export const QuoteCosts = z.object({
  lines: z.array(LineMargin.nullable()).describe("In line order; null while the price or the cost isn't known"),
  totals: z.object({
    net: z.number(),
    cost: z.number(),
    margin: z.number(),
    marginPercent: z.number().nullable(),
    linesWithoutMargin: z.number().int().describe("Left out of these totals: price or cost not known"),
  }),
  minMarginPercent: z.number().nullable().describe("The current setting; null = not checked"),
});

export const PricePreview = z.object({
  lines: z.array(z.object(Amounts)),
  charges: z.array(z.object({ tax: z.number(), total: z.number() })),
  totals: Totals,
  approvalReasons: z.array(z.string()).describe("Why these values would need approval; empty = they wouldn't"),
  costs: QuoteCosts.nullable().describe("null if your role can't see costs"),
});

const updatedAtField = z.iso.datetime().describe("updatedAt of the version you're looking at; 409 if it changed since");
export const VersionActionBody = z.object({ updatedAt: updatedAtField });

export const DecisionBody = z
  .object({
    decision: z.enum(["approve", "reject", "request_changes"]),
    comment: z
      .string()
      .trim()
      .max(2000)
      .nullable()
      .transform((c) => c || null),
    updatedAt: updatedAtField,
  })
  .refine((b) => b.decision === "approve" || b.comment, { message: "Give a reason", path: ["comment"] });

export const ApprovalQueue = z.object({
  items: z.array(
    z.object({
      quoteId: z.uuid(),
      number: z.string(),
      customerCompany: z.string().nullable(),
      version: z.number().int(),
      currency: z.string(),
      grandTotal: z.number(),
      reasons: z.array(z.string()),
      submittedAt: z.string(),
      submittedBy: z.string().nullable(),
      submittedByUserId: z.uuid().nullable(),
    }),
  ),
});

export type SettingsDto = z.infer<typeof Settings>;
export type SettingsInput = z.infer<typeof SettingsBody>;
export type QuoteDetailDto = z.infer<typeof QuoteDetail>;
export type QuoteCostsDto = z.infer<typeof QuoteCosts>;
export type QuoteSummaryDto = z.infer<typeof QuoteSummary>;
export type DraftInput = z.infer<typeof DraftBody>;
export type PriceInput = z.infer<typeof PriceBody>;
