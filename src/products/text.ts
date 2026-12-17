/**
 * Brings catalogue and customer wording closer together before search and
 * embedding: one spelling for inches, no space between a number and its unit,
 * "x" between dimensions.
 */
export function normaliseText(text: string): string {
  return text
    .toLowerCase()
    .replace(/(\d)\s*(?:"|”|″|''|in\b|inch(?:es)?\b)/g, "$1 inch ")
    .replace(/(\d)\s*(?:sq\.?\s*mm|sqmm|mm²|mm2)\b/g, "$1sqmm")
    .replace(/(\d)\s+(mm|cm|m|kg|g|ml|l|w|kw|v|a|ma)\b/g, "$1$2")
    .replace(/(\d(?:mm|cm|m)?)\s*[x×*]\s*(?=\d)/g, "$1 x ")
    .replace(/\s+/g, " ")
    .trim();
}

export const skuKey = (sku: string) => sku.trim().toUpperCase();

/** For spotting the same code written with other separators. "." stays: PIPE-1.5 is not PIPE-15. */
export const compactSku = (sku: string) => skuKey(sku).replace(/[\s\-_/]/g, "");

export const productSearchText = (p: {
  sku: string;
  name: string;
  category?: string | null;
  description?: string | null;
}) => normaliseText([p.name, p.description, p.category, p.sku].filter(Boolean).join(". "));
