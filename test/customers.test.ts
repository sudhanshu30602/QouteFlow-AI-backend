import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CustomerDto } from "../src/customers/schemas.js";
import { customerNameKey } from "../src/customers/text.js";
import { memberships, organizations, products } from "../src/db/schema.js";
import type { QuoteDetailDto } from "../src/quotes/schemas.js";
import type { RfqDetailDto } from "../src/rfqs/schemas.js";
import { createTestApp, DEMO_ORG_ID, fakeExtractor, sampleRfq } from "./helpers/app.js";
import { signToken } from "./helpers/auth.js";

let t: Awaited<ReturnType<typeof createTestApp>>;
beforeEach(async () => {
  t = await createTestApp(
    fakeExtractor(() => ({
      ...sampleRfq,
      lineItems: [{ description: "Hex bolt", productCode: "HB-M8", quantity: 10, unit: "pcs", specs: [], targetPrice: null }],
    })),
  );
});
afterEach(() => t.close());

const northwind = {
  name: "Northwind Fabrication Pvt. Ltd.",
  contactName: "Accounts",
  email: "Accounts@Northwind-Fab.example",
  phone: null,
  address: "Plot 9, Bhosari, Pune 411026",
  taxId: "27BBBBB1111B1Z5",
  notes: "Pays in 45 days",
};
const call = (method: "GET" | "POST" | "PUT", url: string, payload?: object) => t.app.inject({ method, url, payload });
const create = (change = {}) => call("POST", "/v1/customers", { ...northwind, ...change });
const newRfq = async (): Promise<RfqDetailDto> => (await call("POST", "/v1/rfqs/extract", { text: "rfq" })).json();
const names = async (query = "") => (await call("GET", `/v1/customers${query}`)).json().items.map((c: CustomerDto) => c.name);

describe("customer name rule", () => {
  it.each([
    ["ACME Industries, Inc.", "acme industries inc"],
    ["  Smith &  Sons ", "smith and sons"],
    ["Müller GmbH", "müller gmbh"],
  ])("%s → %s", (name, key) => expect(customerNameKey(name)).toBe(key));

  it("keeps legal suffixes apart", () => expect(customerNameKey("Acme Ltd")).not.toBe(customerNameKey("Acme Inc")));
});

describe("customers", () => {
  it("creates, reads, replaces and validates", async () => {
    const res = await create({ notes: "  " });
    expect(res.statusCode).toBe(201);
    const c: CustomerDto = res.json();
    expect(c).toMatchObject({ ...northwind, email: "accounts@northwind-fab.example", notes: null, archived: false, rfqCount: 0 });

    const put = await call("PUT", `/v1/customers/${c.id}`, { ...northwind, phone: "+91 20 1234 5678" });
    expect(put.json()).toMatchObject({ phone: "+91 20 1234 5678" });
    expect((await call("GET", `/v1/customers/${c.id}`)).json()).toMatchObject({ ...put.json(), rfqs: [] });

    for (const [change, message] of [
      [{ name: " " }, /Name is missing/],
      [{ name: "--" }, /letter or digit/],
      [{ email: "not-an-email" }, /Email/],
    ] as const) {
      const bad = await create(change);
      expect(bad.statusCode).toBe(400);
      expect(bad.json().error.details[0].message).toMatch(message);
    }
  });

  it("refuses duplicate names and says which customer exists", async () => {
    const first: CustomerDto = (await create()).json();
    const dup = await create({ name: "northwind fabrication pvt ltd" });
    expect(dup.statusCode).toBe(409);
    expect(dup.json().error).toMatchObject({ code: "DUPLICATE_CUSTOMER", details: { customerId: first.id } });
    const other: CustomerDto = (await create({ name: "Northwind Fabrication LLP" })).json();
    expect((await call("PUT", `/v1/customers/${other.id}`, northwind)).statusCode).toBe(409);
    expect((await call("PUT", `/v1/customers/${first.id}`, { ...northwind, name: "NORTHWIND FABRICATION PVT LTD" })).statusCode).toBe(200);
  });

  it("searches, filters archived and pages by name", async () => {
    await create();
    await create({ name: "Acme Corp", contactName: "Ravi Kumar", email: null });
    const zed: CustomerDto = (await create({ name: "Zed Metals", email: "buy@zed.example" })).json();
    expect(await names("?q=ravi")).toEqual(["Acme Corp"]);
    expect(await names("?q=zed.example")).toEqual(["Zed Metals"]);
    expect(await names("?q=north%20pune")).toEqual([]); // address isn't searched

    await call("POST", `/v1/customers/${zed.id}/archive`);
    expect(await names()).toEqual(["Acme Corp", "Northwind Fabrication Pvt. Ltd."]);
    expect(await names("?status=archived")).toEqual(["Zed Metals"]);
    const page = (await call("GET", "/v1/customers?status=all&limit=2")).json();
    expect(page.nextCursor).toBe("northwind fabrication pvt ltd");
    expect(await names(`?status=all&after=${encodeURIComponent(page.nextCursor)}`)).toEqual(["Zed Metals"]);
    expect((await call("POST", `/v1/customers/${zed.id}/restore`)).json().archived).toBe(false);
  });

  it("suggests, links and unlinks RFQs; archived customers stay on old RFQs only", async () => {
    const rfq = await newRfq();
    expect(rfq).toMatchObject({ linkedCustomer: null, suggestedCustomers: [] });
    const c: CustomerDto = (await create()).json();
    const byEmail: CustomerDto = (await create({ name: "Priya's other firm", email: sampleRfq.customer.email })).json();

    const fresh: RfqDetailDto = (await call("GET", `/v1/rfqs/${rfq.id}`)).json();
    expect(fresh.suggestedCustomers).toEqual([
      { id: c.id, name: c.name, reason: "same_name" },
      { id: byEmail.id, name: byEmail.name, reason: "same_email" },
    ]);

    const linked = await call("PUT", `/v1/rfqs/${rfq.id}/customer`, { customerId: c.id });
    expect(linked.json()).toMatchObject({ linkedCustomer: { id: c.id, archived: false }, suggestedCustomers: [] });
    // The link doesn't change the RFQ's own details or its version for the review form.
    expect(linked.json()).toMatchObject({ customer: sampleRfq.customer, updatedAt: rfq.updatedAt });

    const list = (await call("GET", "/v1/rfqs")).json();
    expect(list.items[0].linkedCustomer).toEqual({ id: c.id, name: c.name });
    expect((await call("GET", `/v1/customers/${c.id}`)).json()).toMatchObject({
      rfqCount: 1,
      rfqs: [{ id: rfq.id, status: "extracted", itemCount: 1, quote: null }],
    });

    await call("POST", `/v1/customers/${c.id}/archive`);
    expect((await call("GET", `/v1/rfqs/${rfq.id}`)).json().linkedCustomer).toMatchObject({ id: c.id, archived: true });
    expect((await call("PUT", `/v1/rfqs/${rfq.id}/customer`, { customerId: c.id })).statusCode).toBe(200);
    const other = await newRfq();
    const refused = await call("PUT", `/v1/rfqs/${other.id}/customer`, { customerId: c.id });
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error.code).toBe("CUSTOMER_ARCHIVED");

    expect((await call("PUT", `/v1/rfqs/${rfq.id}/customer`, { customerId: null })).json().linkedCustomer).toBeNull();
  });

  it("adds a customer from an RFQ in one step", async () => {
    const rfq = await newRfq();
    const res = await call("POST", `/v1/rfqs/${rfq.id}/customer`, { ...northwind, name: sampleRfq.customer.company });
    expect(res.statusCode).toBe(201);
    expect(res.json().linkedCustomer).toMatchObject({ name: sampleRfq.customer.company });
    const again = await call("POST", `/v1/rfqs/${(await newRfq()).id}/customer`, { ...northwind, name: sampleRfq.customer.company });
    expect(again.json().error.code).toBe("DUPLICATE_CUSTOMER");
  });

  it("puts the linked customer's registered details on new quotes", async () => {
    await call("PUT", "/v1/settings", {
      currency: "INR", defaultTaxRate: 18, maxDiscountPercent: 10, quoteValidityDays: 30, approvalThreshold: null,
      legalName: "Acme", address: null, email: null, phone: null, taxId: null,
    });
    await call("POST", "/v1/products/import", { csv: "sku,name,unit,price,currency\nHB-M8,Hex bolt,pcs,6,INR" });
    const rfq = await newRfq();
    const c: CustomerDto = (await create()).json();
    await call("PUT", `/v1/rfqs/${rfq.id}/customer`, { customerId: c.id });
    const { updatedAt, customer, rfqReference, requestedDeliveryDate, deliveryLocation, currency, paymentTerms, notes, missingInfo, items } = rfq;
    await call("PUT", `/v1/rfqs/${rfq.id}/review`, {
      updatedAt, confirm: true, customer: { ...customer, phone: null }, rfqReference, requestedDeliveryDate, deliveryLocation, currency,
      paymentTerms, notes, missingInfo, items,
    });
    const [product] = await t.db.select().from(products).where(eq(products.sku, "HB-M8"));
    await call("PUT", `/v1/rfqs/${rfq.id}/matches/${rfq.items[0]!.id}`, { productId: product!.id });
    const quote: QuoteDetailDto = (await call("POST", `/v1/rfqs/${rfq.id}/quotes`)).json();
    expect(quote.current.customer).toEqual({
      name: northwind.name, // the record's name
      contactName: sampleRfq.customer.contactName, // the RFQ's own details win
      email: sampleRfq.customer.email,
      phone: null, // neither has one
      address: sampleRfq.deliveryLocation,
      billingAddress: northwind.address,
      taxId: northwind.taxId,
    });
    expect((await call("GET", `/v1/customers/${c.id}`)).json().rfqs[0].quote).toMatchObject({
      id: quote.id, number: quote.number, version: 1, status: "draft", currency: "INR",
    });
  });

  it("checks roles and keeps organizations apart", async () => {
    const c: CustomerDto = (await create()).json();
    const rfq = await newRfq();
    const as = async (userId: string, role: "viewer" | "owner" | "procurement", organizationId = DEMO_ORG_ID) => {
      await t.db.insert(memberships).values({ userId, organizationId, role });
      const authorization = `Bearer ${await signToken({ sub: userId })}`;
      return (method: "GET" | "POST" | "PUT", url: string, payload?: object) =>
        t.app.inject({ method, url, payload, headers: { authorization } });
    };
    const viewer = await as("33333333-3333-4333-8333-333333333333", "viewer");
    expect((await viewer("GET", `/v1/customers/${c.id}`)).statusCode).toBe(200);
    expect((await viewer("POST", "/v1/customers", { ...northwind, name: "New" })).statusCode).toBe(403);
    expect((await viewer("POST", `/v1/customers/${c.id}/archive`)).statusCode).toBe(403);
    expect((await viewer("PUT", `/v1/rfqs/${rfq.id}/customer`, { customerId: c.id })).statusCode).toBe(403);
    const procurement = await as("55555555-5555-4555-8555-555555555555", "procurement");
    expect((await procurement("POST", "/v1/customers", { ...northwind, name: "New" })).statusCode).toBe(403);

    const [org] = await t.db.insert(organizations).values({ name: "Other" }).returning();
    const stranger = await as("44444444-4444-4444-8444-444444444444", "owner", org!.id);
    expect((await stranger("GET", `/v1/customers/${c.id}`)).statusCode).toBe(404);
    expect((await stranger("PUT", `/v1/customers/${c.id}`, northwind)).statusCode).toBe(404);
    expect((await stranger("GET", "/v1/customers")).json().items).toEqual([]);
    // Same name is fine in another organization.
    const theirs: CustomerDto = (await stranger("POST", "/v1/customers", northwind)).json();
    // Neither side can link to the other's customer.
    expect((await call("PUT", `/v1/rfqs/${rfq.id}/customer`, { customerId: theirs.id })).statusCode).toBe(404);
  });
});
