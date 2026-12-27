import { z } from "zod";
import { RfqStatus, text } from "../rfqs/schemas.js";

export const CustomerBody = z.object({
  name: z
    .string({ error: "Name is missing" })
    .trim()
    .min(1, "Name is missing")
    .max(300, "Name is longer than 300 characters")
    .refine((s) => /[\p{L}\p{N}]/u.test(s), "Name needs at least one letter or digit"),
  contactName: text("Contact", 200),
  email: z
    .string()
    .trim()
    .max(320, "Email address is too long")
    .refine((e) => e === "" || z.email().safeParse(e).success, "Email address is not valid")
    .transform((e) => e.toLowerCase() || null)
    .nullable(),
  phone: text("Phone", 50),
  address: text("Address", 1000),
  taxId: text("Tax ID", 100),
  notes: text("Notes", 5000),
});

export const Customer = z.object({
  id: z.uuid(),
  name: z.string(),
  contactName: z.string().nullable(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  address: z.string().nullable(),
  taxId: z.string().nullable(),
  notes: z.string().nullable(),
  archived: z.boolean().describe("Archived customers can't be linked to new RFQs but stay on old ones"),
  rfqCount: z.number().int(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const CustomerIdParams = z.object({ id: z.uuid() });

export const CustomerQuery = z.object({
  q: z.string().trim().max(200).optional().describe("Every word must appear in the name, contact, email or phone"),
  status: z.enum(["active", "archived", "all"]).default("active"),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  after: z.string().max(400).optional().describe("nextCursor of the previous page"),
});

export const CustomerList = z.object({ items: z.array(Customer), nextCursor: z.string().nullable() });

export const CustomerRfq = z.object({
  id: z.uuid(),
  status: RfqStatus,
  rfqReference: z.string().nullable(),
  itemCount: z.number().int(),
  createdAt: z.string(),
  quote: z
    .object({
      id: z.uuid(),
      number: z.string().describe("e.g. Q-0007"),
      version: z.number().int(),
      status: z.enum(["draft", "issued", "pending_approval", "approved"]),
      currency: z.string(),
      grandTotal: z.number(),
    })
    .nullable()
    .describe("The RFQ's quote and its latest version"),
});

export const CustomerDetail = Customer.extend({
  rfqs: z.array(CustomerRfq).describe("Newest first, at most 100"),
});

export const LinkCustomerBody = z.object({
  customerId: z.uuid().nullable().describe("null unlinks"),
});

/** Same as a duplicate's error, with the existing customer's id so the client can offer it. */
export const DuplicateDetails = z.object({ customerId: z.uuid() });

export type CustomerInput = z.infer<typeof CustomerBody>;
export type CustomerDto = z.infer<typeof Customer>;
