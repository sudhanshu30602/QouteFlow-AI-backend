import type { LineItem, RFQ } from "./schema.js";

/**
 * Finds where in the RFQ text each value the AI read is written (F09). Plain code, no AI: what it points
 * at is always really in the text, and a value it can't find is reported as not found instead of
 * explained away. It proves that the words are there, not that the AI understood them, so a person
 * still decides.
 */

/** Offsets into the source text, in UTF-16 units like String.slice. */
export interface Span {
  start: number;
  end: number;
}
/** null = the AI gave a value but it isn't written in the text this way. Missing = the AI gave no value. */
export type Found<K extends string> = Partial<Record<K, Span | null>>;
export type HeaderField =
  | "company" | "contactName" | "email" | "phone" | "rfqReference" | "requestedDeliveryDate" | "deliveryLocation" | "currency"
  | "paymentTerms" | "notes";
export type ItemField = "description" | "productCode" | "quantity" | "unit" | "targetPrice";
export interface Evidence {
  header: Found<HeaderField>;
  /** Same order as the AI's items. */
  items: Found<ItemField>[];
}

const contains = (outer: Span, inner: Span) => inner.start >= outer.start && inner.end <= outer.end;
const overlaps = (a: Span, b: Span) => a.start < b.end && b.start < a.end;
const isWordChar = (c: string | undefined) => c !== undefined && /[\p{L}\p{N}]/u.test(c);

// ---------- Text ----------

interface Compact {
  text: string;
  /** Letters and digits only, in lower case… */
  chars: string;
  /** …and where each of them is in the text. */
  at: number[];
}

function compactText(text: string): Compact {
  const chars: string[] = [];
  const at: number[] = [];
  for (let i = 0; i < text.length; i++) {
    if (!isWordChar(text[i])) continue;
    // Some letters get longer in lower case; keep one entry per character of the text.
    chars.push(text[i]!.toLowerCase().charAt(0));
    at.push(i);
  }
  return { text, chars: chars.join(""), at };
}

/** Compares letters and digits only, so "BW 1047" finds "BW-1047" and phone spacing doesn't matter. Whole words only. */
function findCompact({ text, chars, at }: Compact, value: string, allowed: (s: Span) => boolean = () => true): Span | null {
  const wanted = [...value].filter(isWordChar).map((c) => c.toLowerCase().charAt(0)).join("");
  if (!wanted) return null;
  for (let i = chars.indexOf(wanted); i !== -1; i = chars.indexOf(wanted, i + 1)) {
    const start = at[i]!;
    const end = at[i + wanted.length - 1]! + 1;
    if (!isWordChar(text[start - 1]) && !isWordChar(text[end]) && allowed({ start, end })) return { start, end };
  }
  return null;
}

interface Token extends Span {
  key: string;
  numeric: boolean;
}
const STOPWORDS = new Set("a an and are as at be by for from in is it of on or our please the to we with you your".split(" "));

/** Numbers and words apart, so "300mm" and "300 mm" are the same; plurals lose their s. */
function tokenize(text: string): Token[] {
  return [...text.matchAll(/\d+(?:[.,/]\d+)*|[\p{L}\p{M}]+/gu)].map((m) => {
    const numeric = /^\d/.test(m[0]);
    const word = m[0].toLowerCase();
    return {
      start: m.index,
      end: m.index + m[0].length,
      numeric,
      key: numeric ? word.replace(/,(?=\d{2,3}\b)/g, "") : word.length > 3 ? word.replace(/s$/, "") : word,
    };
  });
}

const MIN_COVERAGE = 0.6;

/**
 * The shortest passage with most of the value's words, for text the AI may have tidied up. Every number in
 * the value has to be there: "45 days net" is no evidence for "30 days net".
 */
function findPassage(tokens: Token[], value: string, allowed: (s: Span) => boolean = () => true, after = 0): Span | null {
  const wanted = tokenize(value).filter((t) => !STOPWORDS.has(t.key));
  if (!wanted.length) return null;
  const need = new Map<string, number>();
  for (const t of wanted) need.set(t.key, (need.get(t.key) ?? 0) + 1);
  const numbers = new Set(wanted.filter((t) => t.numeric).map((t) => t.key));
  const maxLength = wanted.length * 2 + 4;

  // The passage has to contain the value's rarest number, so only look around that one: long lists repeat the words.
  let near: number[] | null = null;
  for (const key of numbers) {
    const at = tokens.flatMap((t, i) => (t.key === key ? [i] : []));
    if (!at.length) return null;
    if (!near || at.length < near.length) near = at;
  }
  const starts = near
    ? [...new Set(near.flatMap((at) => Array.from({ length: Math.min(maxLength, at + 1) }, (_, back) => at - back)))].sort((a, b) => a - b)
    : tokens.keys();

  let best: { span: Span; score: number } | null = null;
  for (const i of starts) {
    if (!need.has(tokens[i]!.key)) continue;
    const left = new Map(need);
    let hits = 0;
    for (let j = i; j < Math.min(tokens.length, i + maxLength); j++) {
      const { key, end } = tokens[j]!;
      const n = left.get(key);
      if (!n) continue;
      left.set(key, n - 1);
      hits++;
      const coverage = hits / wanted.length;
      if (coverage < MIN_COVERAGE || [...numbers].some((k) => left.get(k)! > 0)) continue;
      const span = { start: tokens[i]!.start, end };
      if (!allowed(span)) continue;
      const loose = j - i + 1 - hits;
      const score = coverage - loose * 0.03 - (span.start < after ? 0.1 : 0);
      if (!best || score > best.score + 1e-9) best = { span, score };
    }
  }
  return best?.span ?? null;
}

// ---------- Numbers ----------

const SMALL = "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(" ");
const TENS = "twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
const SCALES: Record<string, number> = { dozen: 12, hundred: 100, thousand: 1000, lakh: 100_000 };
const WORDS = [...SMALL, ...TENS, ...Object.keys(SCALES)].join("|");
const NUMBER_WORDS = new RegExp(`(?<![\\p{L}\\p{N}])(?:${WORDS})(?:(?:\\s+and\\s+|[\\s-]+)(?:${WORDS}))*(?![\\p{L}\\p{N}])`, "giu");

function wordsToNumber(phrase: string): number {
  let total = 0;
  let current = 0;
  for (const w of phrase.toLowerCase().split(/[\s-]+/)) {
    const scale = SCALES[w];
    if (SMALL.includes(w)) current += SMALL.indexOf(w);
    else if (TENS.includes(w)) current += (TENS.indexOf(w) + 2) * 10;
    else if (scale) {
      current = (current || 1) * scale;
      if (scale >= 1000) {
        total += current;
        current = 0;
      }
    }
  }
  return total + current;
}

interface NumberInText extends Span {
  /** "1.200" can be 1.2 or 1200. */
  values: number[];
}

/** Numbers that stand for an amount: not list numbering, nor part of a code or size such as M8, DN50 or 50x50. */
function findNumbers(text: string): NumberInText[] {
  const out: NumberInText[] = [];
  for (const m of text.matchAll(/(?<![\p{L}\p{N}.,/])\d+(?:[.,]\d+)*(k(?![\p{L}\p{N}]))?/giu)) {
    const start = m.index;
    const end = start + m[0].length;
    const before = text.slice(text.lastIndexOf("\n", start - 1) + 1, start);
    const next = text.slice(end, end + 4);
    if (/^[\s|(#]*$/.test(before) && (/^\s*[.)](?!\d)/.test(next) || (before.includes("|") && /^\s*\|/.test(next)))) continue;
    if (/^\s?[x×*]\s?\d/i.test(next) || /(?:^|[^\p{L}\d.,])\d[\d.,]*\s?[x×*]\s?$/iu.test(before) || /^\/\d/.test(next)) continue;
    const digits = m[0].replace(/k$/i, "");
    const factor = m[1] ? 1000 : 1;
    const values = [Number(digits.replace(/,/g, ""))];
    if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(digits)) values.push(Number(digits.replace(/\./g, "").replace(",", ".")));
    else if (/^\d+,\d{1,2}$/.test(digits)) values.push(Number(digits.replace(",", ".")));
    out.push({ start, end, values: values.filter(Number.isFinite).map((v) => v * factor) });
  }
  for (const m of text.matchAll(NUMBER_WORDS)) {
    out.push({ start: m.index, end: m.index + m[0].length, values: [wordsToNumber(m[0])] });
  }
  return out.sort((a, b) => a.start - b.start);
}

// ---------- Units, currencies, dates ----------

const UNITS = [
  ["pcs", "pc", "piece", "pieces", "nos", "no", "number", "numbers", "unit", "units", "each", "ea", "nag"],
  ["m", "mtr", "mtrs", "metre", "metres", "meter", "meters"],
  ["kg", "kgs", "kilo", "kilos", "kilogram", "kilograms"],
  ["ton", "tons", "tonne", "tonnes", "mt", "t"],
  ["l", "ltr", "ltrs", "litre", "litres", "liter", "liters"],
  ["pack", "packs", "packet", "packets", "pkt", "pkts"],
  ["box", "boxes"],
  ["ft", "feet", "foot"],
  ["set", "sets"],
];

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const word = (alternatives: string[]) =>
  // A digit may come right before a unit: "500m".
  new RegExp(`(?<![\\p{L}])(?:${[...alternatives].sort((a, b) => b.length - a.length).map(escape).join("|")})(?![\\p{L}\\p{N}])`, "giu");

function unitPattern(unit: string) {
  const u = unit.trim().toLowerCase();
  const stem = u.replace(/s$/, "");
  return word(UNITS.find((group) => group.includes(u)) ?? [u, stem, `${stem}s`, `${stem}es`]);
}

const CURRENCIES: Record<string, RegExp[]> = {
  INR: [/₹/g, word(["rs", "rupee", "rupees"])],
  USD: [/US\s?\$/gi, /(?<![A-Za-z])\$/g, word(["dollar", "dollars"])],
  EUR: [/€/g, word(["euro", "euros"])],
  GBP: [/£/g, word(["pounds sterling", "sterling"])],
  AED: [word(["dirham", "dirhams", "dhs"])],
  SGD: [/S\$/g],
  AUD: [/AU?\$/g],
  JPY: [/¥/g, word(["yen"])],
};

function findCurrency(text: string, code: string): Span | null {
  for (const pattern of [word([code]), ...(CURRENCIES[code.toUpperCase()] ?? [])]) {
    const m = text.matchAll(pattern).next().value;
    if (m) return { start: m.index, end: m.index + m[0].length };
  }
  return null;
}

const MONTHS = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");
const MONTH = "(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?";
const DATE_PATTERNS: [RegExp, (g: string[]) => { y: string | undefined; m: number[]; d: number[] }][] = [
  [/(?<!\d)(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)/g, ([y, m, d]) => ({ y, m: [+m!], d: [+d!] })],
  // Which part is the month isn't decided here: either reading may be the one the AI made.
  [/(?<!\d)(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})(?!\d)/g, ([a, b, y]) => ({ y, m: [+b!, +a!], d: [+a!, +b!] })],
  [new RegExp(`(?<!\\d)(\\d{1,2})(?:st|nd|rd|th)?[\\s-]*(?:of\\s+)?${MONTH}(?:[\\s,-]*(\\d{4}))?(?!\\d)`, "gi"),
    ([d, m, y]) => ({ y, m: [MONTHS.indexOf(m!.toLowerCase()) + 1], d: [+d!] })],
  [new RegExp(`(?<![a-z])${MONTH}[\\s-]*(\\d{1,2})(?:st|nd|rd|th)?(?:[\\s,-]+(\\d{4}))?(?!\\d)`, "gi"),
    ([m, d, y]) => ({ y, m: [MONTHS.indexOf(m!.toLowerCase()) + 1], d: [+d!] })],
];

function findDate(text: string, iso: string): Span | null {
  const [year, month, day] = iso.split("-") as [string, string, string];
  const found: (Span & { score: number })[] = [];
  for (const [pattern, read] of DATE_PATTERNS) {
    for (const match of text.matchAll(pattern)) {
      const { y, m, d } = read(match.slice(1));
      if (y !== undefined && y !== year && y !== year.slice(2)) continue;
      if (!m.some((x, i) => x === +month && d[i] === +day)) continue;
      const near = text.slice(Math.max(0, match.index - 60), match.index);
      const wanted = /deliver|requir|need|ship|dispatch|before|latest|\bby\b|\bdue\b/i.test(near);
      found.push({ start: match.index, end: match.index + match[0].trimEnd().length, score: (wanted ? 2 : 0) + (y ? 1 : 0) });
    }
  }
  const best = found.sort((a, b) => b.score - a.score || a.start - b.start)[0];
  return best ? { start: best.start, end: best.end } : null;
}

// ---------- Items ----------

const lineStart = (text: string, at: number) => text.lastIndexOf("\n", at - 1) + 1;
const lineEnd = (text: string, at: number) => (text.indexOf("\n", at) === -1 ? text.length : text.indexOf("\n", at));

/** Where an item's own numbers can be: its line, and the lines after it, up to its neighbours. */
function itemArea(text: string, anchor: Span, others: Span[]): Span {
  let start = lineStart(text, anchor.start);
  let end = anchor.end;
  for (let i = 0; i < 3 && end < text.length; i++) end = lineEnd(text, end + (i ? 1 : 0));
  for (const o of others) {
    if (o.end <= anchor.start) start = Math.max(start, o.end);
    else if (o.start >= anchor.end) end = Math.min(end, o.start);
  }
  return { start, end };
}

const distance = (a: Span, b: Span) => (overlaps(a, b) ? 0 : a.start >= b.end ? a.start - b.end : b.start - a.end);
const sameLine = (text: string, a: Span, b: Span) => !text.slice(Math.min(a.end, b.end), Math.max(a.start, b.start)).includes("\n");
const nearest = (spans: Span[], cost: (s: Span) => number): Span | null => {
  const best = spans.map((s) => ({ s, c: cost(s) })).sort((a, b) => a.c - b.c)[0]?.s;
  return best ? { start: best.start, end: best.end } : null;
};
const matches = (text: string, pattern: RegExp, area: Span): Span[] =>
  [...text.slice(area.start, area.end).matchAll(pattern)].map((m) => ({ start: area.start + m.index, end: area.start + m.index + m[0].length }));

const PRICE_CUE = /target|price|rate|budget|@|₹|\$|€|£|\brs\b|\binr\b|\busd\b|\beur\b|\bgbp\b|each|\bper\b|\/-/i;

function itemNumbers(text: string, numbers: NumberInText[], item: LineItem, anchor: Span | null, others: Span[]): Found<ItemField> {
  const out: Found<ItemField> = {};
  const area = anchor && itemArea(text, anchor, others);
  const unit = item.unit ? unitPattern(item.unit) : null;
  // A number that belongs to the description, such as the 40 in "M8 x 40", isn't an amount.
  const described = new Set(tokenize(item.description).filter((t) => t.numeric).map((t) => Number(t.key)));
  const candidates = (value: number) =>
    numbers.filter((n) => n.values.includes(value) && !(anchor && described.has(value) && contains(anchor, n)));
  const inArea = (value: number) => (area ? candidates(value).filter((n) => contains(area, n)) : []);
  const followedByUnit = (n: Span) => unit !== null && matches(text, unit, { start: n.end, end: Math.min(text.length, n.end + 12) }).some((u) => /^\s*$/.test(text.slice(n.end, u.start)));
  const priceLike = (n: Span) => PRICE_CUE.test(text.slice(Math.max(lineStart(text, n.start), n.start - 14), n.start)) || /^\s?(\/|each|per\b)/i.test(text.slice(n.end, n.end + 6));

  const names = new Set(tokenize(item.description).filter((t) => !t.numeric && t.key.length > 3 && !STOPWORDS.has(t.key)).map((t) => t.key));
  /** The number elsewhere in the text, close to a word of this item's name and not on another item's line. */
  const mentions = (value: number) =>
    candidates(value).filter((n) => {
      if (others.some((o) => o.start >= lineStart(text, n.start) && o.end <= lineEnd(text, n.end))) return false;
      const near = text.slice(Math.max(lineStart(text, n.start), n.start - 40), Math.min(lineEnd(text, n.end), n.end + 40));
      return tokenize(near).some((t) => names.has(t.key));
    });

  if (item.quantity !== null) {
    out.quantity = nearest(
      inArea(item.quantity),
      (n) =>
        distance(n, anchor!) + (contains(anchor!, n) ? 100 : 0) + (sameLine(text, n, anchor!) ? 0 : 200) + (followedByUnit(n) ? -80 : 0) +
        (/^\p{L}/u.test(text.slice(n.end)) && !followedByUnit(n) ? 150 : 0) + (priceLike(n) ? 60 : 0),
    );
    // A later message can change it far from the item: "make it 80 rails instead of 60".
    out.quantity ??= nearest(mentions(item.quantity), (n) => n.start);
  }
  if (unit) {
    // Table columns can be far apart, so only what is written in between counts.
    const close = (u: Span, by: Span) => text.slice(Math.min(u.end, by.end), Math.max(u.start, by.start)).replace(/[\s|]/g, "").length <= 15;
    const by = out.quantity ?? anchor;
    const line = by && { start: Math.max(lineStart(text, by.start), area?.start ?? 0), end: Math.max(by.end, Math.min(lineEnd(text, by.end), by === anchor || !area || !contains(area, by) ? Infinity : area.end)) };
    out.unit = by && line ? nearest(matches(text, unit, line).filter((u) => close(u, by)), (u) => distance(u, by) + (u.start < by.start ? 40 : 0)) : null;
  }
  if (item.targetPrice !== null) {
    out.targetPrice = nearest(
      inArea(item.targetPrice).filter((n) => !out.quantity || n.start !== out.quantity.start),
      (n) => distance(n, anchor!) + (priceLike(n) ? 0 : 150) + (contains(anchor!, n) ? 100 : 0),
    );
    out.targetPrice ??= nearest(mentions(item.targetPrice).filter(priceLike), (n) => n.start);
  }
  return out;
}

export function locateEvidence(text: string, rfq: Omit<RFQ, "missingInfo" | "injectionSuspected" | "confidence">): Evidence {
  const letters = compactText(text);
  const tokens = tokenize(text);
  const numbers = findNumbers(text);
  const header: Evidence["header"] = {};
  const put = (field: HeaderField, value: string | null, find: (value: string) => Span | null) => {
    if (value?.trim()) header[field] = find(value);
  };
  const compact = (v: string) => findCompact(letters, v);
  const passage = (v: string) => compact(v) ?? findPassage(tokens, v);
  put("company", rfq.customer.company, compact);
  // The name itself rather than the same letters in an email address, if both are there.
  put("contactName", rfq.customer.contactName, (v) => findCompact(letters, v, (s) => text[s.end] !== "@") ?? compact(v));
  put("email", rfq.customer.email, compact);
  put("phone", rfq.customer.phone, (v) => {
    const s = compact(v);
    return s && text[s.start - 1] === "+" ? { ...s, start: s.start - 1 } : s;
  });
  put("rfqReference", rfq.rfqReference, compact);
  put("requestedDeliveryDate", rfq.requestedDeliveryDate, (v) => findDate(text, v));
  put("deliveryLocation", rfq.deliveryLocation, passage);
  put("currency", rfq.currency, (v) => findCurrency(text, v));
  put("paymentTerms", rfq.paymentTerms, passage);
  put("notes", rfq.notes, passage);

  // Items first, each in its own place, because their numbers are looked for around them.
  const taken: Span[] = [];
  let after = 0;
  const free = (s: Span) => !taken.some((t) => overlaps(t, s));
  const anchors = rfq.lineItems.map((item) => {
    const exact = (from: number) => findCompact(letters, item.description, (s) => s.start >= from && free(s));
    const span = exact(after) ?? exact(0) ?? findPassage(tokens, item.description, free, after);
    if (span) {
      taken.push(span);
      after = span.end;
    }
    return span;
  });
  const items = rfq.lineItems.map((item, i): Found<ItemField> => {
    const code = item.productCode?.trim() ? compact(item.productCode) : undefined;
    const anchor = anchors[i] ?? code ?? null;
    return {
      ...(item.description.trim() && { description: anchors[i]! }),
      ...(code !== undefined && { productCode: code }),
      ...itemNumbers(text, numbers, item, anchor, anchors.filter((a, k): a is Span => a !== null && k !== i)),
    };
  });
  return { header, items };
}
