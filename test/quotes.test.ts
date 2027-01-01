import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { memberships, products, quoteVersions } from "../src/db/schema.js";
import type { QuoteDetailDto } from "../src/quotes/schemas.js";
import type { RfqDetailDto } from "../src/rfqs/schemas.js";
import { createTestApp, DEMO_ORG_ID, fakeExtractor, sampleRfq } from "./helpers/app.js";
import { signToken } from "./helpers/auth.js";

const CATALOGUE = `sku,name,unit,price,currency,lead_time_days
HB-M8,Hex bolt M8x40 SS304,pcs,6.25,INR,7
HN-M8,Hex nut M8 SS304,pcs,2.10,USD,
PIPE-1,MS pipe 1 inch,m,410,INR,21`;
const item = (description: string, quantity: number, unit: string) => ({
  description, productCode: null, quantity, unit, specs: [], targetPrice: null,
});
const SETTINGS = {
  currency: "INR", defaultTaxRate: 18, maxDiscountPercent: 10, minMarginPercent: null, quoteValidityDays: 30, approvalThreshold: null as number | null,
  legalName: "Acme Industrial Supplies Pvt Ltd", address: "Pune", email: "sales@acme.example", phone: null, taxId: "27AAAAA0000A1Z5",
};

let t: Awaited<ReturnType<typeof createTestApp>>;
let rfq: RfqDetailDto;

beforeEach(async () => {
  t = await createTestApp(
    fakeExtractor(() => ({
      ...sampleRfq,
      missingInfo: ["Confirm thread pitch"],
      lineItems: [item("hex bolt", 2000, "pcs"), item("hex nut", 2000, "pcs"), item("pipe", 3, "lengths"), item("gold widget", 1, "pcs")],
    })),
  );
  await t.app.inject({ method: "POST", url: "/v1/products/import", payload: { csv: CATALOGUE } });
  rfq = (await t.app.inject({ method: "POST", url: "/v1/rfqs/extract", payload: { text: "rfq" } })).json();
});
afterEach(() => t.close());

const settings = (change = {}) => t.app.inject({ method: "PUT", url: "/v1/settings", payload: { ...SETTINGS, ...change } });
const confirm = async () => {
  const { updatedAt, customer, rfqReference, requestedDeliveryDate, deliveryLocation, currency, paymentTerms, notes, missingInfo, items } = rfq;
  const res = await t.app.inject({
    method: "PUT",
    url: `/v1/rfqs/${rfq.id}/review`,
    payload: { updatedAt, confirm: true, customer, rfqReference, requestedDeliveryDate, deliveryLocation, currency, paymentTerms, notes, missingInfo, items },
  });
  expect(res.statusCode).toBe(200);
  rfq = res.json();
};
const idOf = async (sku: string) => (await t.db.select().from(products).where(eq(products.sku, sku)))[0]!.id;
const decideAll = async () => {
  const choices = [await idOf("HB-M8"), await idOf("HN-M8"), await idOf("PIPE-1"), null];
  for (const [i, productId] of choices.entries()) {
    const res = await t.app.inject({ method: "PUT", url: `/v1/rfqs/${rfq.id}/matches/${rfq.items[i]!.id}`, payload: { productId } });
    expect(res.statusCode).toBe(200);
  }
};
const create = () => t.app.inject({ method: "POST", url: `/v1/rfqs/${rfq.id}/quotes` });
const ready = async (): Promise<QuoteDetailDto> => {
  await settings();
  await confirm();
  await decideAll();
  const res = await create();
  expect(res.statusCode).toBe(201);
  return res.json();
};
const draftBody = (q: QuoteDetailDto, change: Record<string, unknown> = {}) => {
  const v = q.current;
  return {
    updatedAt: v.updatedAt,
    validUntil: v.validUntil,
    deliveryEstimate: v.deliveryEstimate,
    paymentTerms: v.paymentTerms,
    notes: v.notes,
    exclusions: v.exclusions,
    lines: v.lines.map(({ rfqItemId, productId, sku, description, unit, quantity, unitPrice, discountPercent, taxRate }) => ({
      rfqItemId, productId, sku, description, unit, quantity, unitPrice, discountPercent, taxRate,
    })),
    charges: v.charges.map(({ label, amount, taxRate }) => ({ label, amount, taxRate })),
    ...change,
  };
};
const save = (q: QuoteDetailDto, change: Record<string, unknown> = {}) =>
  t.app.inject({ method: "PUT", url: `/v1/quotes/${q.id}/draft`, payload: draftBody(q, change) });
const priced = (q: QuoteDetailDto) => draftBody(q).lines.map((l) => ({ ...l, unitPrice: l.unitPrice ?? 100 }));
const issue = (q: QuoteDetailDto) => t.app.inject({ method: "POST", url: `/v1/quotes/${q.id}/issue`, payload: { updatedAt: q.current.updatedAt } });

describe("settings", () => {
  it("starts empty and only owners and admins can change it", async () => {
    expect((await t.app.inject({ method: "GET", url: "/v1/settings" })).json()).toMatchObject({
      currency: null, defaultTaxRate: 0, maxDiscountPercent: 10, quoteValidityDays: 30, legalName: null,
    });
    expect((await settings()).json()).toEqual({ ...SETTINGS, logoId: null });
    expect((await settings({ currency: "ABC" })).statusCode).toBe(400);
    expect((await settings({ defaultTaxRate: 101 })).statusCode).toBe(400);

    const member = "22222222-2222-4222-8222-222222222222";
    await t.db.insert(memberships).values({ userId: member, organizationId: DEMO_ORG_ID, role: "sales_manager" });
    const res = await t.app.inject({
      method: "PUT", url: "/v1/settings", payload: SETTINGS, headers: { authorization: `Bearer ${await signToken({ sub: member })}` },
    });
    expect(res.statusCode).toBe(403);
  });
});

describe("creating a quote", () => {
  it("needs a confirmed RFQ, a decision for every item and a currency", async () => {
    expect((await create()).json().error.code).toBe("NOT_CONFIRMED");
    await confirm();
    expect((await create()).json().error.code).toBe("MATCHES_UNDECIDED");
    await decideAll();
    expect((await create()).json().error.code).toBe("SETTINGS_MISSING");
    await settings();
    expect((await create()).statusCode).toBe(201);
    const again = await create();
    expect(again.statusCode).toBe(409);
    expect(again.json().error.code).toBe("QUOTE_EXISTS");
  });

  it("builds lines from the chosen products and prices only what matches", async () => {
    const q = await ready();
    expect(q.number).toBe("Q-0001");
    expect(q.openQuestions).toEqual(["Confirm thread pitch"]);
    const v = q.current;
    expect(v).toMatchObject({
      version: 1, status: "draft", currency: "INR", paymentTerms: "Net 45", deliveryEstimate: "21 days from order",
      customer: { name: "Northwind Fabrication Pvt Ltd", contactName: "Priya Nair" }, seller: null,
      pricingRules: { currency: "INR", minorDigits: 2, maxDiscountPercent: 10 },
    });
    expect(v.lines.map((l) => [l.sku, l.unit, l.quantity, l.unitPrice, l.taxRate])).toEqual([
      ["HB-M8", "pcs", 2000, 6.25, 18], // same currency and unit: priced
      ["HN-M8", "pcs", 2000, null, 18], // USD product: a person prices it
      ["PIPE-1", "m", 3, null, 18], // RFQ asked in "lengths", product sold per m
      [null, "pcs", 1, null, 18], // nothing fits: kept as a custom line
    ]);
    expect(v.totals).toEqual({ subtotal: 12500, discountTotal: 0, chargesTotal: 0, taxTotal: 2250, grandTotal: 14750, unpricedLines: 3 });
  });

  it("numbers quotes per organization", async () => {
    const q = await ready();
    expect(q.number).toBe("Q-0001");
    const list = (await t.app.inject({ method: "GET", url: "/v1/quotes" })).json();
    expect(list.items).toMatchObject([{ id: q.id, number: "Q-0001", status: "draft", grandTotal: 14750, customerCompany: "Northwind Fabrication Pvt Ltd" }]);
    expect((await t.app.inject({ method: "GET", url: `/v1/quotes?rfqId=${rfq.id}` })).json().items).toHaveLength(1);
  });
});

describe("editing a draft", () => {
  it("recalculates on the backend and previews without saving", async () => {
    const q = await ready();
    const lines = priced(q);
    lines[0]!.discountPercent = 5;
    const charges = [{ label: "Freight", amount: 1500, taxRate: 18 }];
    const preview = await t.app.inject({ method: "POST", url: `/v1/quotes/${q.id}/price`, payload: { lines, charges } });
    expect(preview.statusCode).toBe(200);
    const res = await save(q, { lines, charges, notes: "Prices ex-works" });
    expect(res.statusCode).toBe(200);
    const saved: QuoteDetailDto = res.json();
    expect(saved.current.totals).toEqual(preview.json().totals);
    expect(saved.current.totals).toMatchObject({ subtotal: 212275, discountTotal: 625, chargesTotal: 1500, unpricedLines: 0 });
    expect(saved.current.notes).toBe("Prices ex-works");
    expect(saved.current.charges).toEqual([{ label: "Freight", amount: 1500, taxRate: 18, tax: 270, total: 1770 }]);
  });

  it("rejects invalid numbers with the line that is wrong", async () => {
    const q = await ready();
    const lines = priced(q);
    lines[1]!.quantity = -2;
    const res = await save(q, { lines });
    expect(res.statusCode).toBe(422);
    expect(res.json().error).toMatchObject({ code: "INVALID_PRICE", message: "Line 2: Quantity can't be negative" });
  });

  it("lets anyone give a bigger discount, but then the quote needs approval", async () => {
    const q = await ready();
    const lines = priced(q);
    lines[0]!.discountPercent = 25;
    const preview = await t.app.inject({ method: "POST", url: `/v1/quotes/${q.id}/price`, payload: { lines, charges: [] } });
    expect(preview.json().approvalReasons).toEqual(["Line 1: discount above the 10% limit"]);
    const saved: QuoteDetailDto = (await save(q, { lines })).json();
    expect(saved.current.approval.reasons).toEqual(["Line 1: discount above the 10% limit"]);
    const res = await issue(saved);
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toMatchObject({ code: "APPROVAL_REQUIRED", details: { reasons: ["Line 1: discount above the 10% limit"] } });
  });

  it("refuses stale edits and products from other organizations", async () => {
    const q = await ready();
    expect((await save(q)).statusCode).toBe(200);
    expect((await save(q)).json().error.code).toBe("CONFLICT");
    const fresh: QuoteDetailDto = (await t.app.inject({ method: "GET", url: `/v1/quotes/${q.id}` })).json();
    const lines = priced(fresh);
    lines[0]!.productId = "33333333-3333-4333-8333-333333333333";
    expect((await save(fresh, { lines })).json().error.code).toBe("UNKNOWN_REFERENCE");
  });
});

describe("issuing and versions", () => {
  it("issues only complete quotes and freezes them", async () => {
    let q = await ready();
    const blocked = await issue(q);
    expect(blocked.statusCode).toBe(422);
    expect(blocked.json().error.details).toEqual([{ path: "lines", message: "3 line(s) have no unit price" }]);

    q = (await save(q, { lines: priced(q) })).json();
    await settings({ legalName: null });
    expect((await issue(q)).json().error.details).toEqual([{ path: "seller.legalName", message: "Add your company's legal name in Settings" }]);
    await settings();

    const res = await issue(q);
    expect(res.statusCode).toBe(200);
    const issued: QuoteDetailDto = res.json();
    expect(issued.current).toMatchObject({ status: "issued", seller: { name: SETTINGS.legalName, taxId: SETTINGS.taxId } });
    expect(issued.current.issuedAt).not.toBeNull();

    // Frozen: neither edits nor a second issue change it, and later settings changes don't leak in.
    expect((await save(issued)).json().error.code).toBe("NOT_EDITABLE");
    await settings({ legalName: "Renamed Ltd", maxDiscountPercent: 50 });
    const again: QuoteDetailDto = (await t.app.inject({ method: "GET", url: `/v1/quotes/${q.id}?version=1` })).json();
    expect(again.current.seller?.name).toBe(SETTINGS.legalName);
    expect(again.current.pricingRules.maxDiscountPercent).toBe(10);
  });

  it("refuses past validity dates", async () => {
    let q = await ready();
    q = (await save(q, { lines: priced(q), validUntil: "2020-01-01" })).json();
    expect((await issue(q)).json().error.details).toEqual([{ path: "validUntil", message: "The validity date has passed" }]);
  });

  it("changes go into a new version; old versions stay as issued", async () => {
    let q = await ready();
    q = (await save(q, { lines: priced(q) })).json();
    q = (await issue(q)).json();
    const v1Total = q.current.totals.grandTotal;

    const revise = () => t.app.inject({ method: "POST", url: `/v1/quotes/${q.id}/versions` });
    const v2: QuoteDetailDto = (await revise()).json();
    expect(v2.current).toMatchObject({ version: 2, status: "draft", seller: null });
    expect(v2.current.lines).toHaveLength(4);
    expect(v2.versions.map((v) => [v.version, v.status])).toEqual([[1, "issued"], [2, "draft"]]);
    expect((await revise()).json().error.code).toBe("DRAFT_EXISTS");

    const lines = draftBody(v2).lines.slice(0, 1);
    const edited: QuoteDetailDto = (await save(v2, { lines })).json();
    expect(edited.current.totals.grandTotal).not.toBe(v1Total);
    const v1: QuoteDetailDto = (await t.app.inject({ method: "GET", url: `/v1/quotes/${q.id}?version=1` })).json();
    expect(v1.current.lines).toHaveLength(4);
    expect(v1.current.totals.grandTotal).toBe(v1Total);
    expect((await t.db.select().from(quoteVersions)).length).toBe(2);
  });

  it("renders drafts and issued versions as PDF", async () => {
    let q = await ready();
    const pdf = (version: number) => t.app.inject({ method: "GET", url: `/v1/quotes/${q.id}/versions/${version}/pdf` });
    const draft = await pdf(1);
    expect(draft.statusCode).toBe(200);
    expect(draft.headers["content-type"]).toBe("application/pdf");
    expect(draft.rawPayload.subarray(0, 5).toString()).toBe("%PDF-");
    expect(draft.headers["content-disposition"]).toContain("Q-0001-v1.pdf");

    q = (await save(q, { lines: priced(q) })).json();
    await issue(q);
    expect((await pdf(1)).statusCode).toBe(200);
    expect((await pdf(9)).statusCode).toBe(404);
  });

  it("keeps quotes inside their organization", async () => {
    const q = await ready();
    const other = "44444444-4444-4444-8444-444444444444";
    const created = await t.app.inject({
      method: "POST", url: "/v1/organizations", payload: { name: "Other" },
      headers: { authorization: `Bearer ${await signToken({ sub: other })}` },
    });
    expect(created.statusCode).toBe(201);
    const auth = { authorization: `Bearer ${await signToken({ sub: other })}` };
    expect((await t.app.inject({ method: "GET", url: `/v1/quotes/${q.id}`, headers: auth })).statusCode).toBe(404);
    expect((await t.app.inject({ method: "GET", url: `/v1/quotes/${q.id}/versions/1/pdf`, headers: auth })).statusCode).toBe(404);
    expect((await t.app.inject({ method: "GET", url: "/v1/quotes", headers: auth })).json().items).toEqual([]);
  });
});

describe("approval", () => {
  const SALES = "22222222-2222-4222-8222-222222222222";
  const APPROVER = "33333333-3333-4333-8333-333333333333";
  const as = async (sub: string) => ({ authorization: `Bearer ${await signToken({ sub, email: `${sub.slice(0, 4)}@acme.example` })}` });
  const call = async (sub: string | null, method: "POST" | "GET", url: string, payload?: object) =>
    t.app.inject({ method, url, payload, headers: sub ? await as(sub) : {} });

  /** A complete quote over the approval limit, made by a sales rep. */
  const needsApproval = async () => {
    await t.db.insert(memberships).values([
      { userId: SALES, organizationId: DEMO_ORG_ID, role: "sales_rep", email: "2222@acme.example" },
      { userId: APPROVER, organizationId: DEMO_ORG_ID, role: "approver", email: "3333@acme.example" },
    ]);
    const q = await ready();
    await settings({ approvalThreshold: 1000 });
    const saved: QuoteDetailDto = (await save(q, { lines: priced(q) })).json();
    expect(saved.current.approval.reasons).toEqual(["Total is at or above the approval limit of INR 1,000"]);
    return saved;
  };

  it("submit → approve → issue, with each step recorded on that version", async () => {
    const q = await needsApproval();
    expect((await issue(q)).json().error.code).toBe("APPROVAL_REQUIRED");

    const pending: QuoteDetailDto = (await call(SALES, "POST", `/v1/quotes/${q.id}/submit`, { updatedAt: q.current.updatedAt })).json();
    expect(pending.current.status).toBe("pending_approval");
    expect((await save(pending)).json().error.code).toBe("NOT_EDITABLE"); // locked while waiting

    const queue = (await call(APPROVER, "GET", "/v1/approvals")).json();
    expect(queue.items).toMatchObject([{ quoteId: q.id, version: 1, submittedBy: "2222@acme.example", reasons: pending.current.approval.reasons }]);

    // The submitter can't approve, a sales rep can't decide at all, and the approver can't issue.
    expect((await call(SALES, "POST", `/v1/quotes/${q.id}/decision`, { decision: "approve", comment: null, updatedAt: pending.current.updatedAt })).statusCode).toBe(403);
    const approved: QuoteDetailDto = (
      await call(APPROVER, "POST", `/v1/quotes/${q.id}/decision`, { decision: "approve", comment: "OK for key account", updatedAt: pending.current.updatedAt })
    ).json();
    expect(approved.current.status).toBe("approved");
    expect((await call(APPROVER, "POST", `/v1/quotes/${q.id}/issue`, { updatedAt: approved.current.updatedAt })).statusCode).toBe(403);

    const issued: QuoteDetailDto = (await call(SALES, "POST", `/v1/quotes/${q.id}/issue`, { updatedAt: approved.current.updatedAt })).json();
    expect(issued.current.status).toBe("issued");
    expect(issued.current.approval.history.map((h) => [h.action, h.by, h.grandTotal])).toEqual([
      ["submitted", "2222@acme.example", q.current.totals.grandTotal],
      ["approved", "3333@acme.example", q.current.totals.grandTotal],
    ]);
    expect(issued.current.approval.history[1]!.comment).toBe("OK for key account");
  });

  it("reject and request changes need a reason and send the version back to draft", async () => {
    const q = await needsApproval();
    let v: QuoteDetailDto = (await call(SALES, "POST", `/v1/quotes/${q.id}/submit`, { updatedAt: q.current.updatedAt })).json();
    const noReason = await call(APPROVER, "POST", `/v1/quotes/${q.id}/decision`, { decision: "reject", comment: "  ", updatedAt: v.current.updatedAt });
    expect(noReason.statusCode).toBe(400);
    v = (await call(APPROVER, "POST", `/v1/quotes/${q.id}/decision`, { decision: "request_changes", comment: "Freight missing", updatedAt: v.current.updatedAt })).json();
    expect(v.current.status).toBe("draft");
    expect(v.current.approval.history.at(-1)).toMatchObject({ action: "changes_requested", comment: "Freight missing" });
    expect((await call(APPROVER, "GET", "/v1/approvals")).json().items).toEqual([]);
  });

  it("an approval doesn't survive edits: reopening drops it", async () => {
    const q = await needsApproval();
    let v: QuoteDetailDto = (await call(SALES, "POST", `/v1/quotes/${q.id}/submit`, { updatedAt: q.current.updatedAt })).json();
    v = (await call(APPROVER, "POST", `/v1/quotes/${q.id}/decision`, { decision: "approve", comment: null, updatedAt: v.current.updatedAt })).json();
    expect((await save(v)).json().error.code).toBe("NOT_EDITABLE");
    v = (await call(SALES, "POST", `/v1/quotes/${q.id}/reopen`, { updatedAt: v.current.updatedAt })).json();
    expect(v.current.status).toBe("draft");
    expect((await issue(v)).json().error.code).toBe("APPROVAL_REQUIRED");
  });

  it("is refused when the rules don't apply, and an owner may approve their own submission", async () => {
    const q = await ready();
    const saved: QuoteDetailDto = (await save(q, { lines: priced(q) })).json();
    expect((await call(null, "POST", `/v1/quotes/${q.id}/submit`, { updatedAt: saved.current.updatedAt })).json().error.code).toBe("APPROVAL_NOT_NEEDED");

    await settings({ approvalThreshold: 1000 });
    const fresh: QuoteDetailDto = (await t.app.inject({ method: "GET", url: `/v1/quotes/${q.id}` })).json();
    const v: QuoteDetailDto = (await call(null, "POST", `/v1/quotes/${q.id}/submit`, { updatedAt: fresh.current.updatedAt })).json();
    const ok = await call(null, "POST", `/v1/quotes/${q.id}/decision`, { decision: "approve", comment: null, updatedAt: v.current.updatedAt });
    expect(ok.json().current.status).toBe("approved");
  });
});
