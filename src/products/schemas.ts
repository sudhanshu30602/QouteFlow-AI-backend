import { z } from "zod";
import { decimal, text } from "../rfqs/schemas.js";

const required = (label: string, max: number) =>
  z
    .string({ error: `${label} is missing` })
    .trim()
    .min(1, `${label} is missing`)
    .max(max, `${label} is longer than ${max} characters`);

export const ProductBody = z
  .object({
    sku: required("SKU", 100),
    name: required("Name", 300),
    description: text("Description", 2000),
    category: text("Category", 100),
    unit: required("Unit", 50),
    price: decimal("Price", 4).nonnegative("Price can't be negative").nullable(),
    cost: decimal("Cost", 4)
      .nonnegative("Cost can't be negative")
      .nullable()
      .optional()
      .describe("What one unit costs you, in the same currency as the price. Left out: stays as it is"),
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/, "Currency must be a 3-letter code such as USD")
      .nullable(),
    leadTimeDays: z
      .number()
      .int("Lead time must be a whole number of days")
      .min(0, "Lead time can't be negative")
      .max(3650, "Lead time is too long")
      .nullable(),
    active: z.boolean().describe("Inactive products are never suggested and can't be chosen"),
  })
  .refine((p) => p.price === null || p.currency !== null, { path: ["currency"], message: "A price needs a currency" })
  .refine((p) => p.cost == null || p.currency !== null, { path: ["currency"], message: "A cost needs a currency" });

export const Product = z.object({
  id: z.uuid(),
  sku: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  category: z.string().nullable(),
  unit: z.string(),
  price: z.number().nullable().describe("null = not known"),
  cost: z.number().nullable().optional().describe("null = not known. Missing if your role can't see costs"),
  currency: z.string().nullable(),
  leadTimeDays: z.number().int().nullable(),
  active: z.boolean(),
  updatedAt: z.string(),
});

export const ProductIdParams = z.object({ id: z.uuid() });

export const ProductQuery = z.object({
  q: z.string().trim().max(200).optional().describe("Every word must appear in the SKU, name, category or description"),
  active: z.enum(["true", "false"]).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  after: z.string().max(100).optional().describe("nextCursor of the previous page"),
});

export const ProductList = z.object({ items: z.array(Product), nextCursor: z.string().nullable() });

export const MAX_IMPORT_ROWS = 1000;
export const ImportBody = z.object({
  csv: z
    .string()
    .min(1, "The file is empty")
    .max(900_000, "The file is too large")
    .describe("Header row with sku, name, unit; optional description, category, price, cost, currency, lead_time_days, active"),
});
export const ImportResult = z.object({ created: z.number().int(), updated: z.number().int() });

export type ProductInput = z.infer<typeof ProductBody>;
export type ProductDto = z.infer<typeof Product>;
