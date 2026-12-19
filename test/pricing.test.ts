import { describe, expect, it } from "vitest";
import { priceQuote, PricingError, pricingRules } from "../src/quotes/pricing.js";

const inr = pricingRules("INR", 10);
const line = (quantity: number, unitPrice: number | null, discountPercent = 0, taxRate = 18) => ({
  quantity, unitPrice, discountPercent, taxRate,
});

describe("pricing engine", () => {
  it("prices lines in order gross → discount → net → tax, rounded per line", () => {
    const r = priceQuote(inr, [line(2000, 6.25, 5), line(3, 333.3333, 0, 12)], [{ label: "Freight", amount: 1500, taxRate: 18 }]);
    expect(r.lines[0]).toEqual({ gross: 12500, discount: 625, net: 11875, tax: 2137.5, total: 14012.5 });
    // 3 × 333.3333 = 999.9999 → 1000.00; tax 12% = 120.00
    expect(r.lines[1]).toEqual({ gross: 1000, discount: 0, net: 1000, tax: 120, total: 1120 });
    expect(r.charges).toEqual([{ tax: 270, total: 1770 }]);
    expect(r.totals).toEqual({
      subtotal: 12875, discountTotal: 625, chargesTotal: 1500, taxTotal: 2527.5, grandTotal: 16902.5, unpricedLines: 0,
    });
  });

  it("avoids floating-point errors and rounds half up", () => {
    // 0.1 + 0.2 style traps: 3 × 0.1 = 0.30 exactly; 0.125 → 0.13
    const r = priceQuote(inr, [line(3, 0.1, 0, 0), line(1, 0.125, 0, 0), line(1, 0.005, 0, 10)], []);
    expect(r.lines.map((l) => l!.net)).toEqual([0.3, 0.13, 0.01]);
    expect(r.totals.grandTotal).toBe(0.44);
  });

  it("uses the currency's decimals", () => {
    expect(priceQuote(pricingRules("JPY", 10), [line(1, 99.5, 0, 0)], []).totals.grandTotal).toBe(100);
    expect(priceQuote(pricingRules("KWD", 10), [line(1, 1.2345, 0, 0)], []).totals.grandTotal).toBe(1.235);
  });

  it("totals always equal the sum of the lines", () => {
    const lines = Array.from({ length: 50 }, (_, i) => line(Number((1 + (i % 7) * 0.333).toFixed(3)), Number((17.4321 + i).toFixed(4)), i % 11, [0, 5, 12, 18, 28][i % 5]!));
    const r = priceQuote(inr, lines, []);
    const sum = (k: "net" | "tax") => Math.round(r.lines.reduce((s, l) => s + l![k] * 100, 0));
    expect(Math.round(r.totals.subtotal * 100)).toBe(sum("net"));
    expect(Math.round(r.totals.taxTotal * 100)).toBe(sum("tax"));
  });

  it("leaves unpriced lines out and counts them", () => {
    const r = priceQuote(inr, [line(1, null), line(2, 10, 0, 0)], []);
    expect(r.lines[0]).toBeNull();
    expect(r.totals).toMatchObject({ grandTotal: 20, unpricedLines: 1 });
  });

  it.each([
    [[line(0, 1)], [], "lines.0.quantity", /more than 0/],
    [[line(-1, 1)], [], "lines.0.quantity", /negative/],
    [[line(1.0001, 1)], [], "lines.0.quantity", /3 decimals/],
    [[line(1, -5)], [], "lines.0.unitPrice", /negative/],
    [[line(1, 1.00001)], [], "lines.0.unitPrice", /4 decimals/],
    [[line(1, 1, 101)], [], "lines.0.discountPercent", /more than 100%/],
    [[line(1, 1, 0, 18.123)], [], "lines.0.taxRate", /2 decimals/],
    [[], [{ label: "x", amount: 1.005, taxRate: 0 }], "charges.0.amount", /2 decimals/],
    [[line(1, Number.NaN)], [], "lines.0.unitPrice", /not a number/],
  ])("rejects invalid values (%#)", (lines, charges, path, message) => {
    try {
      priceQuote(inr, lines, charges);
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(PricingError);
      expect((err as PricingError).path).toBe(path);
      expect((err as PricingError).message).toMatch(message);
    }
  });

  it("rejects totals too large to store exactly", () => {
    expect(() => priceQuote(inr, [line(999_999, 9_999_999)], [])).toThrow(/too large/);
  });

  it("rejects unknown currencies", () => {
    expect(() => pricingRules("XXQ", 10)).toThrow(PricingError);
  });
});
