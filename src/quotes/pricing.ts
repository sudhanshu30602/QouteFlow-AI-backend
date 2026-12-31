/**
 * Quote calculations (F12). The only place totals are computed: the frontend shows
 * what this returns, and the AI never touches prices or totals.
 *
 * Rules (also stored with every quote version as `PricingRules`):
 * - Quantities have up to 3 decimals, unit prices up to 4, percentages up to 2.
 * - All arithmetic is on integers (bigint), never floating point.
 * - Each amount is rounded to the currency's minor unit (2 decimals for INR/USD,
 *   0 for JPY, 3 for KWD), half up, per line and in this order:
 *     gross    = quantity × unit price
 *     discount = gross × discount %
 *     net      = gross − discount
 *     tax      = net × tax %
 *   Totals are sums of the rounded line amounts, so the lines always add up to them.
 * - Extra charges (shipping, packing…) are fixed amounts with their own tax rate.
 * - Lines without a unit price are left out of the totals and counted in `unpricedLines`;
 *   a quote can't be issued while any remain.
 */

export const PRICING_RULES_VERSION = "1";
export const MAX_TOTAL = 999_999_999_999; // in major units; keeps every minor amount below 2^53

export interface PricingRules {
  version: string;
  currency: string;
  minorDigits: number;
  rounding: "half-up, per line";
  maxDiscountPercent: number;
}

export interface LineInput {
  quantity: number;
  unitPrice: number | null;
  discountPercent: number;
  taxRate: number;
}

export interface ChargeInput {
  label: string;
  amount: number;
  taxRate: number;
}

export interface LineAmounts {
  gross: number;
  discount: number;
  net: number;
  tax: number;
  total: number;
}

export interface Totals {
  subtotal: number; // sum of line net amounts
  discountTotal: number;
  chargesTotal: number;
  taxTotal: number;
  grandTotal: number;
  unpricedLines: number;
}

export class PricingError extends Error {
  constructor(
    message: string,
    public readonly path?: string,
  ) {
    super(message);
    this.name = "PricingError";
  }
}

/** Decimal places of the currency's minor unit, from the ICU data built into Node. */
export function minorDigits(currency: string): number {
  if (!Intl.supportedValuesOf("currency").includes(currency)) throw new PricingError(`Unknown currency ${currency}`);
  try {
    return new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;
  } catch {
    throw new PricingError(`Unknown currency ${currency}`);
  }
}

export function pricingRules(currency: string, maxDiscountPercent: number): PricingRules {
  return {
    version: PRICING_RULES_VERSION,
    currency,
    minorDigits: minorDigits(currency),
    rounding: "half-up, per line",
    maxDiscountPercent,
  };
}

/** Exact integer for n × 10^places; rejects values with more decimals than allowed. */
function scaled(n: number, places: number, label: string, path: string): bigint {
  if (!Number.isFinite(n)) throw new PricingError(`${label} is not a number`, path);
  if (n < 0) throw new PricingError(`${label} can't be negative`, path);
  const fixed = n.toFixed(places);
  if (Number(fixed) !== n) throw new PricingError(`${label} can have at most ${places} decimals`, path);
  return BigInt(fixed.replace(".", ""));
}

const pow10 = (n: number) => 10n ** BigInt(n);

/** n / d rounded half up, for n ≥ 0 and d > 0. */
const roundDiv = (n: bigint, d: bigint) => (2n * n + d) / (2n * d);

function percent(n: number, label: string, path: string, max = 100): bigint {
  const p = scaled(n, 2, label, path);
  if (p > BigInt(max) * 100n) throw new PricingError(`${label} can't be more than ${max}%`, path);
  return p;
}

/** Line amounts in minor units. */
function lineMinor(line: LineInput, digits: number, path: string) {
  const qty = scaled(line.quantity, 3, "Quantity", `${path}.quantity`);
  if (qty === 0n) throw new PricingError("Quantity must be more than 0", `${path}.quantity`);
  const disc = percent(line.discountPercent, "Discount", `${path}.discountPercent`);
  const taxRate = percent(line.taxRate, "Tax rate", `${path}.taxRate`);
  if (line.unitPrice === null) return null;
  const price = scaled(line.unitPrice, 4, "Unit price", `${path}.unitPrice`);
  const gross = roundDiv(qty * price * pow10(digits), pow10(7));
  const discount = roundDiv(gross * disc, 10_000n);
  const net = gross - discount;
  const tax = roundDiv(net * taxRate, 10_000n);
  return { gross, discount, net, tax };
}

export interface PricedQuote {
  lines: (LineAmounts | null)[];
  charges: { tax: number; total: number }[];
  totals: Totals;
}

/** Prices every line and charge. Throws PricingError on the first invalid value. */
export function priceQuote(rules: PricingRules, lines: LineInput[], charges: ChargeInput[]): PricedQuote {
  const d = rules.minorDigits;
  const major = (minor: bigint) => Number(minor) / 10 ** d;
  let subtotal = 0n,
    discountTotal = 0n,
    chargesTotal = 0n,
    taxTotal = 0n,
    unpricedLines = 0;

  const pricedLines = lines.map((line, i) => {
    const m = lineMinor(line, d, `lines.${i}`);
    if (!m) {
      unpricedLines++;
      return null;
    }
    subtotal += m.net;
    discountTotal += m.discount;
    taxTotal += m.tax;
    return { gross: major(m.gross), discount: major(m.discount), net: major(m.net), tax: major(m.tax), total: major(m.net + m.tax) };
  });

  const pricedCharges = charges.map((c, i) => {
    const amount = scaled(c.amount, d, "Charge amount", `charges.${i}.amount`);
    const tax = roundDiv(amount * percent(c.taxRate, "Tax rate", `charges.${i}.taxRate`), 10_000n);
    chargesTotal += amount;
    taxTotal += tax;
    return { tax: major(tax), total: major(amount + tax) };
  });

  const grand = subtotal + chargesTotal + taxTotal;
  if (grand > BigInt(MAX_TOTAL) * pow10(d)) throw new PricingError("The quote total is too large");
  return {
    lines: pricedLines,
    charges: pricedCharges,
    totals: {
      subtotal: major(subtotal),
      discountTotal: major(discountTotal),
      chargesTotal: major(chargesTotal),
      taxTotal: major(taxTotal),
      grandTotal: major(grand),
      unpricedLines,
    },
  };
}

// ---------- Margin ----------

/**
 * Margin = net amount − cost, before tax; margin % = margin ÷ net. Extra charges are left out: their cost
 * isn't known. A line without a price or a known cost has no margin and is counted, never treated as free.
 */
export interface LineMargin {
  unitCost: number;
  cost: number;
  margin: number;
  /** null when the net amount is 0. */
  marginPercent: number | null;
}

export interface MarginSummary {
  /** Of the lines that have a margin. */
  net: number;
  cost: number;
  margin: number;
  marginPercent: number | null;
  /** Lines left out because the price or the cost isn't known. */
  linesWithoutMargin: number;
}

export interface CostedLine {
  quantity: number;
  unitCost: number | null;
  net: number | null;
}

/** Cost and net in minor units, or null if either isn't known. */
function costMinor(line: CostedLine, digits: number, path: string) {
  if (line.unitCost === null || line.net === null) return null;
  const qty = scaled(line.quantity, 3, "Quantity", path);
  const unitCost = scaled(line.unitCost, 4, "Cost", path);
  return { net: scaled(line.net, digits, "Net amount", path), cost: roundDiv(qty * unitCost * pow10(digits), pow10(7)) };
}

/** margin ÷ net in %, 2 decimals, half away from zero. */
function marginPercent(net: bigint, cost: bigint) {
  if (net === 0n) return null;
  const margin = net - cost;
  const size = roundDiv((margin < 0n ? -margin : margin) * 10_000n, net);
  return Number(margin < 0n ? -size : size) / 100;
}

export function priceMargins(digits: number, lines: CostedLine[]): { lines: (LineMargin | null)[]; totals: MarginSummary } {
  const major = (minor: bigint) => Number(minor) / 10 ** digits;
  let net = 0n,
    cost = 0n,
    linesWithoutMargin = 0;
  const out = lines.map((line, i) => {
    const m = costMinor(line, digits, `lines.${i}`);
    if (!m) {
      linesWithoutMargin++;
      return null;
    }
    net += m.net;
    cost += m.cost;
    return { unitCost: line.unitCost!, cost: major(m.cost), margin: major(m.net - m.cost), marginPercent: marginPercent(m.net, m.cost) };
  });
  return {
    lines: out,
    totals: { net: major(net), cost: major(cost), margin: major(net - cost), marginPercent: marginPercent(net, cost), linesWithoutMargin },
  };
}

/** Compared exactly, not on the rounded %: 14.996% is below a 15% minimum. null = can't be judged. */
export function belowMinMargin(digits: number, line: CostedLine, minPercent: number): boolean | null {
  const m = costMinor(line, digits, "line");
  if (!m) return null;
  return (m.net - m.cost) * 10_000n < m.net * scaled(minPercent, 2, "Minimum margin", "minMarginPercent");
}
