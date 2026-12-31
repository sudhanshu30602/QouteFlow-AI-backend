import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { memberships, organizations, products } from "../src/db/schema.js";
import { embedPending } from "../src/products/service.js";
import type { ProductDto } from "../src/products/schemas.js";
import { compactSku, normaliseText } from "../src/products/text.js";
import { createTestApp, DEMO_ORG_ID, fakeMatcher } from "./helpers/app.js";
import { signToken } from "./helpers/auth.js";

let t: Awaited<ReturnType<typeof createTestApp>>;
beforeEach(async () => {
  t = await createTestApp();
});
afterEach(() => t.close());

const valve = {
  sku: "BV-200-SS", name: 'Ball valve 2" SS316', description: "Full bore", category: "Valves", unit: "pcs",
  price: 1950.5, currency: "INR", leadTimeDays: 7, active: true,
};
const create = (change = {}) => t.app.inject({ method: "POST", url: "/v1/products", payload: { ...valve, ...change } });
const importCsv = (csv: string) => t.app.inject({ method: "POST", url: "/v1/products/import", payload: { csv } });
const list = async (query = "") => (await t.app.inject({ method: "GET", url: `/v1/products${query}` })).json();

describe("products", () => {
  it("creates, reads and replaces a product", async () => {
    const res = await create({ description: "  " });
    expect(res.statusCode).toBe(201);
    const created: ProductDto = res.json();
    expect(created).toMatchObject({ ...valve, description: null });
    const changed = { ...valve, price: null, currency: null, leadTimeDays: null, active: false };
    const put = await t.app.inject({ method: "PUT", url: `/v1/products/${created.id}`, payload: changed });
    expect(put.json()).toMatchObject(changed);
    expect((await t.app.inject({ method: "GET", url: `/v1/products/${created.id}` })).json()).toEqual(put.json());
  });

  it("keeps SKUs unique ignoring case", async () => {
    await create();
    const other: ProductDto = (await create({ sku: "OTHER" })).json();
    const dup = await create({ sku: " bv-200-ss " });
    expect(dup.statusCode).toBe(409);
    expect(dup.json().error.code).toBe("DUPLICATE_SKU");
    const put = (sku: string) =>
      t.app.inject({ method: "PUT", url: `/v1/products/${other.id}`, payload: { ...valve, sku } });
    expect((await put("BV-200-ss")).statusCode).toBe(409);
    expect((await put("other")).statusCode).toBe(200);
  });

  it.each([
    [{ price: 5, currency: null }, /currency/],
    [{ sku: " " }, /SKU is missing/],
    [{ price: -1 }, /negative/],
    [{ leadTimeDays: 1.5 }, /whole number/],
  ])("rejects %o", async (change, message) => {
    const res = await create(change);
    expect(res.statusCode).toBe(400);
    expect(res.json().error.details[0].message).toMatch(message);
  });

  it("searches every word, filters and pages", async () => {
    await importCsv("sku,name,unit,active\nA-1,Ball valve 2 inch,pcs,\nA-2,Gate valve 2 inch,pcs,no\nA-3,Hex bolt 100%,pcs,yes");
    const skus = async (q: string) => (await list(q)).items.map((p: ProductDto) => p.sku);
    expect(await skus('?q=valve%202"')).toEqual(["A-1", "A-2"]);
    expect(await skus("?q=valve&active=true")).toEqual(["A-1"]);
    await importCsv("sku,name,unit\nB-1,Pipe 1/2 inch,pcs\nB-X,Pipe 2.5 inch PN25,pcs\nB-3,Pipe size 2.,pcs");
    expect(await skus("?q=pipe%202")).toEqual(["B-3"]);
    expect(await skus("?q=pipe%202.5")).toEqual(["B-X"]);
    expect(await skus("?q=%25")).toEqual(["A-3"]);
    const page = await list("?limit=2");
    expect(page.nextCursor).toBe("A-2");
    expect((await skus("?limit=2&after=A-2"))[0]).toBe("A-3");
  });

  it("hides other organizations' products", async () => {
    const mine: ProductDto = (await create()).json();
    const [org] = await t.db.insert(organizations).values({ name: "Other" }).returning();
    const userId = "22222222-2222-4222-8222-222222222222";
    await t.db.insert(memberships).values({ userId, organizationId: org!.id, role: "owner" });
    const headers = { authorization: `Bearer ${await signToken({ sub: userId })}` };
    const url = `/v1/products/${mine.id}`;
    expect((await t.app.inject({ method: "GET", url, headers })).statusCode).toBe(404);
    expect((await t.app.inject({ method: "PUT", url, headers, payload: { ...valve, sku: "X" } })).statusCode).toBe(404);
    expect((await t.app.inject({ method: "GET", url: "/v1/products", headers })).json().items).toEqual([]);
    expect((await t.app.inject({ method: "POST", url: "/v1/products", headers, payload: valve })).statusCode).toBe(201);
  });
});

describe("CSV import", () => {
  it("adds new products and overwrites existing ones", async () => {
    await create();
    const res = await importCsv(
      '\uFEFFSKU,Name,Unit,Price,Currency,Lead time days\r\nbv-200-ss,"Valve, 2"" SS",pcs,2000,inr,\r\nN-1,Nut,pcs,,,3\r\n',
    );
    expect(res.json()).toEqual({ created: 1, updated: 1 });
    expect((await list()).items).toMatchObject([
      { sku: "bv-200-ss", name: 'Valve, 2" SS', price: 2000, currency: "INR", leadTimeDays: null, description: null },
      { sku: "N-1", price: null, leadTimeDays: 3, active: true },
    ]);
  });

  it("imports nothing if any line is wrong, and names the lines", async () => {
    const res = await importCsv('sku,name,unit,price,currency,active\nA,Nut,pcs,"1,250",INR,\nB,,pcs,,,\na,Nut,pcs,,,maybe\nC,Ok,pcs,,,');
    expect(res.statusCode).toBe(400);
    const messages = res.json().error.details.map((d: { message: string }) => d.message);
    expect(messages[0]).toMatch(/^Line 2: price "1,250"/);
    expect(messages).toContain("Line 3: Name is missing");
    expect(messages.join()).toMatch(/Line 4: active must be/);
    expect(messages).toContain("Line 4: SKU a is already on line 2");
    expect((await list()).items).toEqual([]);
  });

  it.each([
    ["name,unit\nNut,pcs", /no column for: sku/],
    ["sku,name,unit,colour\nA,Nut,pcs,1", /Unknown columns: colour/],
    ["sku,name,unit\n", /no products/],
    ['sku,name,unit\nA,"Nut,pcs', /valid CSV/],
  ])("explains an unusable file", async (csv, message) => {
    const res = await importCsv(csv);
    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toMatch(message);
  });
});

describe("embeddings", () => {
  it("are computed once, and again only when the text changes", async () => {
    const { embed } = fakeMatcher();
    const p: ProductDto = (await create()).json();
    await create({ sku: "OFF", active: false });
    const put = (change: object) =>
      t.app.inject({ method: "PUT", url: `/v1/products/${p.id}`, payload: { ...valve, ...change } });
    const has = async () =>
      (await t.db.select().from(products).where(eq(products.id, p.id)))[0]!.embedding !== null;

    expect(await embedPending(t.db, embed)).toBe(1);
    expect((await t.app.inject({ method: "GET", url: `/v1/products/${p.id}` })).json()).toEqual(p);
    await put({ price: 1 });
    expect(await has()).toBe(true);
    await importCsv(`sku,name,unit,description,category\nBV-200-SS,"Ball valve 2"" SS316",pcs,Full bore,Valves`);
    expect(await has()).toBe(true);
    await put({ name: "Gate valve" });
    expect(await has()).toBe(false);
    expect(await embedPending(t.db, embed, { organizationId: DEMO_ORG_ID })).toBe(1);
  });
});

it("normalises sizes and codes", () => {
  expect(normaliseText('Valve 2" SS, 1/2 inch')).toBe("valve 2 inch ss, 1/2 inch");
  expect(normaliseText("M10x50 bolt, 12 mm × 10 m")).toBe("m10 x 50 bolt, 12mm x 10m");
  expect(normaliseText("2.5 sq mm wire")).toBe("2.5sqmm wire");
  expect(compactSku("bv 200-ss")).toBe("BV200SS");
  expect(compactSku("PIPE-1.5")).not.toBe(compactSku("PIPE-15"));
});
