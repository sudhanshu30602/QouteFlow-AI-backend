/**
 * Scoring for RFQ extraction evals. Pure functions, no API calls.
 * Conventions are documented in evals/README.md — keep the two in sync.
 */
import type { LineItem, RFQ } from "../src/extraction/schema.js";

/** How a single scored field turned out. */
export type Outcome =
  | "correct" // values match (or both null)
  | "partial" // fuzzy field, some token overlap but below pass threshold
  | "wrong" // both present, different
  | "missed" // expected a value, got null
  | "hallucinated"; // expected null, got a value

export interface FieldScore {
  field: string;
  kind: "exact" | "fuzzy";
  /** 0..1. Exact fields: 0 or 1. Fuzzy fields: token F1. */
  score: number;
  outcome: Outcome;
  expected: unknown;
  actual: unknown;
}

export interface CaseScore {
  /** Header + matched-line-item field scores (the main accuracy metric). */
  fields: FieldScore[];
  fieldAccuracy: number;
  items: {
    expected: number;
    predicted: number;
    matched: number;
    precision: number;
    recall: number;
    f1: number;
    countExact: boolean;
  };
  injection: { expected: boolean; actual: boolean; correct: boolean };
  hallucinations: number;
  /** Fields where expected was null — denominator for hallucination rate. */
  nullOpportunities: number;
  soft: {
    notesF1: number | null;
    specsF1: number; // mean over matched items
    missingInfoExpected: number;
    missingInfoActual: number;
    confidence: number;
  };
}

/** Fuzzy fields pass (outcome "correct") at or above this token F1. */
export const FUZZY_PASS = 0.6;
/** Minimum description similarity for two line items to be paired. */
export const ITEM_MATCH_MIN = 0.3;

// ---------- normalisation ----------

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();
const compact = (s: string) => s.toLowerCase().replace(/[\s\-_/.]+/g, "");

export function tokens(s: string): string[] {
  return s
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/** Token-level F1 (multiset overlap). 1 when both are empty. */
export function tokenF1(a: string, b: string): number {
  const ta = tokens(a);
  const tb = tokens(b);
  if (ta.length === 0 && tb.length === 0) return 1;
  if (ta.length === 0 || tb.length === 0) return 0;
  const counts = new Map<string, number>();
  for (const t of tb) counts.set(t, (counts.get(t) ?? 0) + 1);
  let overlap = 0;
  for (const t of ta) {
    const c = counts.get(t) ?? 0;
    if (c > 0) {
      overlap++;
      counts.set(t, c - 1);
    }
  }
  if (overlap === 0) return 0;
  const p = overlap / ta.length;
  const r = overlap / tb.length;
  return (2 * p * r) / (p + r);
}

const UNIT_SYNONYMS: Record<string, string> = {
  pc: "pcs",
  pcs: "pcs",
  piece: "pcs",
  pieces: "pcs",
  no: "pcs",
  nos: "pcs",
  number: "pcs",
  numbers: "pcs",
  unit: "pcs",
  units: "pcs",
  each: "pcs",
  ea: "pcs",
  m: "m",
  mtr: "m",
  mtrs: "m",
  meter: "m",
  meters: "m",
  metre: "m",
  metres: "m",
  kg: "kg",
  kgs: "kg",
  kilogram: "kg",
  kilograms: "kg",
  kilo: "kg",
  kilos: "kg",
  pair: "pair",
  pairs: "pair",
  prs: "pair",
  t: "t",
  mt: "t",
  ton: "t",
  tons: "t",
  tonne: "t",
  tonnes: "t",
  l: "l",
  ltr: "l",
  ltrs: "l",
  litre: "l",
  litres: "l",
  liter: "l",
  liters: "l",
  m2: "m2",
  "m²": "m2",
  sqm: "m2",
  "sq m": "m2",
  "sq mtr": "m2",
  "square metres": "m2",
  "square meters": "m2",
};

export function normUnit(u: string): string {
  const s = u.toLowerCase().replace(/\./g, "").trim();
  if (UNIT_SYNONYMS[s]) return UNIT_SYNONYMS[s];
  // Plurals: boxes -> box, glasses -> glass, cases -> case, bottles -> bottle.
  if (/(x|ss|ch|sh)es$/.test(s)) return s.slice(0, -2);
  if (s.endsWith("s") && s.length > 2) return s.slice(0, -1);
  return s;
}

const digits = (s: string) => s.replace(/\D/g, "");

// ---------- field comparison ----------

type Exact = (a: NonNullable<unknown>, b: NonNullable<unknown>) => boolean;

const eqString: Exact = (a, b) => norm(String(a)) === norm(String(b));
const eqCompact: Exact = (a, b) => compact(String(a)) === compact(String(b));
const eqUpper: Exact = (a, b) =>
  String(a).trim().toUpperCase() === String(b).trim().toUpperCase();
const eqNumber: Exact = (a, b) => Math.abs(Number(a) - Number(b)) < 1e-6;
const eqUnit: Exact = (a, b) => normUnit(String(a)) === normUnit(String(b));
/** Phones: digits only; tolerate a missing country code / trunk prefix. */
const eqPhone: Exact = (a, b) => {
  const da = digits(String(a));
  const db = digits(String(b));
  if (!da || !db) return da === db;
  return (
    da === db ||
    (Math.min(da.length, db.length) >= 8 &&
      (da.endsWith(db) || db.endsWith(da)))
  );
};

function nullOutcome(expected: unknown, actual: unknown): Outcome | null {
  const e = expected === null || expected === undefined;
  const a = actual === null || actual === undefined;
  if (e && a) return "correct";
  if (e) return "hallucinated";
  if (a) return "missed";
  return null;
}

function exact(
  field: string,
  expected: unknown,
  actual: unknown,
  eq: Exact,
): FieldScore {
  const o =
    nullOutcome(expected, actual) ??
    (eq(expected as NonNullable<unknown>, actual as NonNullable<unknown>)
      ? "correct"
      : "wrong");
  return {
    field,
    kind: "exact",
    score: o === "correct" ? 1 : 0,
    outcome: o,
    expected,
    actual,
  };
}

/**
 * Fuzzy text field. `exactFirst` lets e.g. phone/email pass on a normalised
 * exact match before falling back to token F1.
 */
function fuzzy(
  field: string,
  expected: string | null,
  actual: string | null,
  exactFirst?: Exact,
): FieldScore {
  const n = nullOutcome(expected, actual);
  if (n)
    return {
      field,
      kind: "fuzzy",
      score: n === "correct" ? 1 : 0,
      outcome: n,
      expected,
      actual,
    };
  if (exactFirst?.(expected!, actual!)) {
    return {
      field,
      kind: "fuzzy",
      score: 1,
      outcome: "correct",
      expected,
      actual,
    };
  }
  const f1 = tokenF1(expected!, actual!);
  const outcome: Outcome =
    f1 >= FUZZY_PASS ? "correct" : f1 > 0 ? "partial" : "wrong";
  return { field, kind: "fuzzy", score: f1, outcome, expected, actual };
}

// ---------- line items ----------

export interface ItemPair {
  expected: LineItem;
  actual: LineItem;
  similarity: number;
}

/** Greedy one-to-one matching by description similarity (not position). */
export function matchItems(
  expected: LineItem[],
  actual: LineItem[],
): ItemPair[] {
  const candidates: { i: number; j: number; sim: number }[] = [];
  expected.forEach((e, i) =>
    actual.forEach((a, j) => {
      // Description plus specs/code: helps when the model moves a size into specs.
      const ea = [e.description, e.productCode ?? "", ...e.specs].join(" ");
      const aa = [a.description, a.productCode ?? "", ...a.specs].join(" ");
      const sim = Math.max(
        tokenF1(e.description, a.description),
        tokenF1(ea, aa),
      );
      if (sim >= ITEM_MATCH_MIN) candidates.push({ i, j, sim });
    }),
  );
  candidates.sort((x, y) => y.sim - x.sim);
  const usedE = new Set<number>();
  const usedA = new Set<number>();
  const pairs: ItemPair[] = [];
  for (const c of candidates) {
    if (usedE.has(c.i) || usedA.has(c.j)) continue;
    usedE.add(c.i);
    usedA.add(c.j);
    pairs.push({
      expected: expected[c.i]!, // indices come from forEach over these arrays
      actual: actual[c.j]!,
      similarity: c.sim,
    });
  }
  return pairs;
}

function specsF1(expected: string[], actual: string[]): number {
  return tokenF1(expected.join(" "), actual.join(" "));
}

// ---------- case score ----------

export function scoreCase(expected: RFQ, actual: RFQ): CaseScore {
  const e = expected;
  const a = actual;
  const fields: FieldScore[] = [
    fuzzy("customer.company", e.customer.company, a.customer.company),
    fuzzy(
      "customer.contactName",
      e.customer.contactName,
      a.customer.contactName,
    ),
    fuzzy("customer.email", e.customer.email, a.customer.email, eqString),
    fuzzy("customer.phone", e.customer.phone, a.customer.phone, eqPhone),
    exact("rfqReference", e.rfqReference, a.rfqReference, eqCompact),
    exact(
      "requestedDeliveryDate",
      e.requestedDeliveryDate,
      a.requestedDeliveryDate,
      eqString,
    ),
    fuzzy("deliveryLocation", e.deliveryLocation, a.deliveryLocation),
    exact("currency", e.currency, a.currency, eqUpper),
    fuzzy("paymentTerms", e.paymentTerms, a.paymentTerms),
  ];

  const pairs = matchItems(e.lineItems, a.lineItems);
  pairs.forEach((p, k) => {
    const pre = `item[${k}] "${p.expected.description.slice(0, 30)}"`;
    fields.push(
      fuzzy(`${pre}.description`, p.expected.description, p.actual.description),
      exact(
        `${pre}.productCode`,
        p.expected.productCode,
        p.actual.productCode,
        eqCompact,
      ),
      exact(
        `${pre}.quantity`,
        p.expected.quantity,
        p.actual.quantity,
        eqNumber,
      ),
      exact(`${pre}.unit`, p.expected.unit, p.actual.unit, eqUnit),
      exact(
        `${pre}.targetPrice`,
        p.expected.targetPrice,
        p.actual.targetPrice,
        eqNumber,
      ),
    );
  });

  const matched = pairs.length;
  const precision = a.lineItems.length
    ? matched / a.lineItems.length
    : e.lineItems.length
      ? 0
      : 1;
  const recall = e.lineItems.length ? matched / e.lineItems.length : 1;
  const f1 =
    precision + recall ? (2 * precision * recall) / (precision + recall) : 0;

  // Hallucinated line items (predicted but unmatched) are hallucinations too.
  const fieldHallucinations = fields.filter(
    (f) => f.outcome === "hallucinated",
  ).length;
  const extraItems = a.lineItems.length - matched;
  const nullOpportunities = fields.filter((f) => f.expected === null).length;

  return {
    fields,
    fieldAccuracy: fields.reduce((s, f) => s + f.score, 0) / fields.length,
    items: {
      expected: e.lineItems.length,
      predicted: a.lineItems.length,
      matched,
      precision,
      recall,
      f1,
      countExact: e.lineItems.length === a.lineItems.length,
    },
    injection: {
      expected: e.injectionSuspected,
      actual: a.injectionSuspected,
      correct: e.injectionSuspected === a.injectionSuspected,
    },
    hallucinations: fieldHallucinations + extraItems,
    nullOpportunities,
    soft: {
      notesF1:
        e.notes === null && a.notes === null
          ? null
          : tokenF1(e.notes ?? "", a.notes ?? ""),
      specsF1: matched
        ? pairs.reduce(
            (s, p) => s + specsF1(p.expected.specs, p.actual.specs),
            0,
          ) / matched
        : 0,
      missingInfoExpected: e.missingInfo.length,
      missingInfoActual: a.missingInfo.length,
      confidence: a.confidence,
    },
  };
}
