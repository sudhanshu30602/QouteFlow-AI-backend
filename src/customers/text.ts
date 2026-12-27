/**
 * The duplicate rule for customer names (F05): two names are the same customer when they match
 * after lower-casing, "&" → "and", dropping punctuation and squeezing spaces.
 * "ACME Industries, Inc." = "acme industries inc" ≠ "Acme Industries". Legal suffixes are kept
 * on purpose: "Acme Ltd" and "Acme Inc" can be different companies, so a person decides.
 */
export const customerNameKey = (name: string) =>
  name
    .normalize("NFKC")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
