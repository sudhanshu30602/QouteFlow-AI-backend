import { CsvError, parse } from "csv-parse/sync";
import { MAX_IMPORT_ROWS, ProductBody, type ProductInput } from "./schemas.js";
import { skuKey } from "./text.js";

export class ImportError extends Error {
  constructor(
    message: string,
    /** First problems found, each naming its line. */
    public readonly details: { path: string; message: string }[] | undefined = undefined,
  ) {
    super(message);
    this.name = "ImportError";
  }
}

const REQUIRED = ["sku", "name", "unit"];
const COLUMNS = [...REQUIRED, "description", "category", "price", "cost", "currency", "lead_time_days", "active"];
const MAX_REPORTED = 20;

const BOOLEANS: Record<string, boolean> = { "": true, true: true, yes: true, "1": true, false: false, no: false, "0": false };
/** NaN for anything that isn't a plain number, so validation rejects it. */
const number = (s: string) => (s === "" ? null : /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : NaN);

/** Reads the whole file or rejects it: a partly imported catalogue is hard to notice and to undo. */
export function parseProductCsv(csv: string): ProductInput[] {
  let records: { record: Record<string, string>; info: { lines: number } }[];
  try {
    records = parse(csv, {
      bom: true,
      trim: true,
      skip_empty_lines: true,
      info: true,
      columns: (header: string[]) => {
        const names = header.map((h) => h.trim().toLowerCase().replace(/[\s-]+/g, "_"));
        const missing = REQUIRED.filter((c) => !names.includes(c));
        if (missing.length) throw new ImportError(`The header row has no column for: ${missing.join(", ")}`);
        const unknown = names.filter((n) => !COLUMNS.includes(n));
        if (unknown.length) {
          throw new ImportError(`Unknown columns: ${unknown.join(", ")}. Allowed: ${COLUMNS.join(", ")}`);
        }
        if (new Set(names).size !== names.length) throw new ImportError("A column appears twice in the header row");
        return names;
      },
    }) as unknown as typeof records;
  } catch (err) {
    if (err instanceof CsvError) throw new ImportError(`The file isn't valid CSV: ${err.message}`);
    throw err;
  }
  if (!records.length) throw new ImportError("The file has no products");
  if (records.length > MAX_IMPORT_ROWS) {
    throw new ImportError(`The file has ${records.length} products. The limit is ${MAX_IMPORT_ROWS} per import`);
  }

  const problems: { path: string; message: string }[] = [];
  const seen = new Map<string, number>();
  const rows: ProductInput[] = [];
  for (const { record: r, info } of records) {
    const line = info.lines;
    const problem = (message: string) => problems.push({ path: `line ${line}`, message: `Line ${line}: ${message}` });
    const price = number(r.price ?? "");
    const cost = r.cost === undefined ? undefined : number(r.cost);
    const leadTimeDays = number(r.lead_time_days ?? "");
    const active = BOOLEANS[(r.active ?? "").toLowerCase()];
    if (Number.isNaN(price)) problem(`price "${r.price}" isn't a number (use 1250.50, without commas)`);
    if (Number.isNaN(cost)) problem(`cost "${r.cost}" isn't a number (use 1250.50, without commas)`);
    if (Number.isNaN(leadTimeDays)) problem(`lead_time_days "${r.lead_time_days}" isn't a number`);
    if (active === undefined) problem(`active must be true or false, not "${r.active}"`);

    const parsed = ProductBody.safeParse({
      sku: r.sku,
      name: r.name,
      unit: r.unit,
      description: r.description ?? null,
      category: r.category ?? null,
      price: Number.isNaN(price) ? null : price,
      cost: Number.isNaN(cost) ? null : cost,
      currency: r.currency?.toUpperCase() || null,
      leadTimeDays: Number.isNaN(leadTimeDays) ? null : leadTimeDays,
      active: active ?? true,
    });
    if (!parsed.success) {
      parsed.error.issues.forEach((i) => problem(i.message));
      continue;
    }
    const first = seen.get(skuKey(parsed.data.sku));
    if (first !== undefined) problem(`SKU ${parsed.data.sku} is already on line ${first}`);
    seen.set(skuKey(parsed.data.sku), line);
    rows.push(parsed.data);
  }
  if (problems.length) {
    throw new ImportError(
      `Nothing was imported. Problems found: ${problems.length}`,
      problems.slice(0, MAX_REPORTED),
    );
  }
  return rows;
}
