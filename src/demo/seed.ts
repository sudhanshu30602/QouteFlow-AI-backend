import { randomUUID } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import sharp from "sharp";
import { buildApp } from "../app.js";
import type { Clarifier } from "../clarifications/draft.js";
import type { ClarificationListDto, DraftDto } from "../clarifications/schemas.js";
import type { CustomerDto } from "../customers/schemas.js";
import type { Db } from "../db/client.js";
import { memberships, organizations, products, rfqs } from "../db/schema.js";
import type { Matcher } from "../matching/suggest.js";
import { embedPending } from "../products/service.js";
import type { QuoteDetailDto } from "../quotes/schemas.js";
import type { Extractor } from "../rfqs/service.js";
import type { RfqDetailDto } from "../rfqs/schemas.js";
import { day, SCENARIOS, type Scenario } from "./scenarios.js";

/**
 * Fills a new workspace with demo data by calling the API's own routes, so prices, approvals, history and
 * numbering are what the app really produces. Emails always run in demo mode: nothing is sent.
 */

export const DEMO_NAME = "Meridian Industrial Supplies";

interface Options {
  db: Db;
  extractor: Extractor;
  matcher: Matcher;
  clarifier?: Clarifier;
  /** Signed up already, and not in any workspace. */
  user: { id: string; email: string };
  catalogueCsv: string;
  /** The free Gemini tier allows 100 embeddings a minute. */
  embedPauseMs?: number;
  log?: (message: string) => void;
}

/** Shapes only: text would depend on the fonts of this computer. */
const LOGO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="300" viewBox="0 0 200 100">
  <circle cx="50" cy="50" r="44" fill="none" stroke="#0f4c81" stroke-width="8"/>
  <path d="M50 6v88M6 50h88" stroke="#0f4c81" stroke-width="4"/><ellipse cx="50" cy="50" rx="20" ry="44" fill="none" stroke="#0f4c81" stroke-width="4"/>
  <path d="M112 90V14l34 42 34-42v76" fill="none" stroke="#e07a1f" stroke-width="14" stroke-linejoin="round" stroke-linecap="round"/></svg>`;

export async function seedDemo({ db, extractor, matcher, clarifier, user, catalogueCsv, embedPauseMs = 61_000, log = () => {} }: Options) {
  const [taken] = await db.select({ id: memberships.userId }).from(memberships).where(eq(memberships.userId, user.id));
  if (taken) throw new Error("This account already has a workspace. Sign up with a new account for the demo");

  // Teammates exist only so work can be shared out. They have no sign-in.
  const people = {
    owner: user,
    rep: { id: randomUUID(), email: "priya.sales@meridian.example" },
    approver: { id: randomUUID(), email: "arjun.manager@meridian.example" },
  };
  const app = await buildApp({
    db, extractor, matcher, clarifier,
    // Requests never leave this process: the "token" is just the person's id.
    verifyToken: async (id) => Object.values(people).find((p) => p.id === id)!,
  });
  type Who = keyof typeof people;
  const call = async <T>(who: Who, method: "GET" | "POST" | "PUT", url: string, payload?: object): Promise<T> => {
    const res = await app.inject({ method, url, payload, headers: { authorization: `Bearer ${people[who].id}` } });
    if (res.statusCode >= 400) throw new Error(`${method} ${url}: ${res.statusCode} ${res.body.slice(0, 500)}`);
    return res.json() as T;
  };

  const { organization } = await call<{ organization: { id: string } }>("owner", "POST", "/v1/organizations", { name: DEMO_NAME });
  const organizationId = organization.id;
  try {
    await db.insert(memberships).values([
      { userId: people.rep.id, organizationId, role: "sales_rep", email: people.rep.email },
      { userId: people.approver.id, organizationId, role: "sales_manager", email: people.approver.email },
    ]);
    await call("owner", "PUT", "/v1/settings", {
      currency: "INR", defaultTaxRate: 18, maxDiscountPercent: 10, minMarginPercent: 15, quoteValidityDays: 30, approvalThreshold: 500_000,
      legalName: `${DEMO_NAME} Pvt Ltd`, address: "Unit 9, Bhosari Industrial Estate, Pune 411026",
      email: "sales@meridian.example", phone: "+91 20 5550 0100", taxId: "27AAAAA0000A1Z5",
    });
    await call("owner", "PUT", "/v1/settings/logo", { data: (await sharp(Buffer.from(LOGO_SVG)).png().toBuffer()).toString("base64") });
    await call("owner", "POST", "/v1/products/import", { csv: catalogueCsv });
    log("Workspace, settings and catalogue are ready. Reading the RFQs with AI…");

    const embedAll = async () => {
      while (await embedPending(db, matcher.embed, { organizationId })) {
        const [left] = await db
          .select({ n: sql<number>`count(*)::int` })
          .from(products)
          .where(sql`${products.organizationId} = ${organizationId} and ${products.active} and ${products.embedding} is null`);
        if (!left!.n) return;
        log(`Preparing products for AI search: ${left!.n} left`);
        await new Promise((r) => setTimeout(r, embedPauseMs));
      }
    };
    const readAll = async () => {
      const read: { s: Scenario; rfq: RfqDetailDto }[] = [];
      for (const s of SCENARIOS) {
        read.push({ s, rfq: await call<RfqDetailDto>(s.owner ?? "owner", "POST", "/v1/rfqs/extract", { text: s.text }) });
        log(`Read: ${s.company}`);
      }
      return read;
    };
    // allSettled: both must have stopped before a failure removes the workspace.
    const [read, embedded] = await Promise.allSettled([readAll(), embedAll()]);
    if (read.status === "rejected") throw read.reason;
    if (embedded.status === "rejected") throw embedded.reason;

    const catalogue = new Map(
      (await db.select().from(products).where(eq(products.organizationId, organizationId))).map((p) => [p.sku, p]),
    );
    for (const { s, rfq } of read.value) {
      await advance(s, rfq);
      log(`Done: ${s.company} (${s.stage})`);
    }
    return { organizationId, rfqs: read.value.length };

    async function advance(s: Scenario, rfq: RfqDetailDto) {
      const who: Who = s.owner ?? "owner";
      const url = `/v1/rfqs/${rfq.id}`;
      if (s.stage !== "new") {
        const customer = await call<CustomerDto>("owner", "POST", "/v1/customers", {
          name: s.company, contactName: s.contact, email: s.email, phone: s.phone, address: s.address, taxId: null, notes: null,
        });
        await call(who, "PUT", `${url}/customer`, { customerId: customer.id });
      }
      await call("owner", "PUT", `${url}/plan`, {
        ownerId: s.owner && people[s.owner].id, priority: s.priority, dueDate: s.dueInDays === null ? null : day(s.dueInDays),
      });
      if (s.followUp) await call(who, "POST", `${url}/follow-ups`, { title: s.followUp.title, dueDate: day(s.followUp.dueInDays) });

      if (s.stage === "asked" && rfq.missingInfo.length) {
        const questions = rfq.missingInfo;
        const { subject, message } = await call<DraftDto>(who, "POST", `${url}/clarifications/draft`, { questions });
        await call<ClarificationListDto>(who, "POST", `${url}/clarifications`, { questions, subject, message });
      }
      if (s.items.length) await quote(s, rfq, who);
      if (s.note) await call(who, "POST", `${url}/notes`, s.note);
      if (s.stage === "won") await call(who, "POST", `${url}/close`, { outcome: "won" });
      if (s.stage === "lost") await call(who, "POST", `${url}/close`, { outcome: "lost", reason: s.lostReason });
      // Spreads the RFQs over the last weeks. History keeps the real time: it can't be changed.
      await db
        .update(rfqs)
        .set({ createdAt: new Date(Date.now() - s.receivedDaysAgo * 86_400_000), updatedAt: sql`${rfqs.updatedAt}` })
        .where(eq(rfqs.id, rfq.id));
    }

    async function quote(s: Scenario, extracted: RfqDetailDto, who: Who) {
      const url = `/v1/rfqs/${extracted.id}`;
      const { updatedAt } = await call<RfqDetailDto>(who, "GET", url);
      const { rfqReference, requestedDeliveryDate, deliveryLocation, currency, paymentTerms, notes, missingInfo } = extracted;
      // The person's part of the review: the right quantity and unit for every item.
      const items = s.items.map(({ find, sku, quantity }) => {
        const product = catalogue.get(sku)!;
        const ai = extracted.items.find((i) => find.test(i.description));
        return {
          ...(ai && { id: ai.id }), description: ai?.description ?? product.name, productCode: ai?.productCode ?? null,
          quantity, unit: product.unit, specs: ai?.specs ?? [], targetPrice: ai?.targetPrice ?? null,
        };
      });
      const reviewed = await call<RfqDetailDto>(who, "PUT", `${url}/review`, {
        updatedAt, confirm: true, items,
        customer: { company: s.company, contactName: s.contact, email: s.email, phone: s.phone },
        rfqReference, requestedDeliveryDate, deliveryLocation, currency, paymentTerms, notes, missingInfo,
      });
      await call(who, "POST", `${url}/matches`);
      // Left as suggestions, so the demo can show a person deciding.
      if (s.stage === "confirmed") return;
      for (const [i, { sku }] of s.items.entries()) {
        await call(who, "PUT", `${url}/matches/${reviewed.items[i]!.id}`, { productId: catalogue.get(sku)!.id });
      }

      const created = await call<QuoteDetailDto>(who, "POST", `${url}/quotes`);
      const v = created.current;
      const saved = await call<QuoteDetailDto>(who, "PUT", `/v1/quotes/${created.id}/draft`, {
        updatedAt: v.updatedAt, validUntil: v.validUntil, deliveryEstimate: "7 to 10 working days", paymentTerms: v.paymentTerms ?? "Net 30",
        notes: v.notes, exclusions: "Unloading at site",
        lines: v.lines.map(({ rfqItemId, productId, sku, description, unit, quantity, unitPrice, taxRate }) => ({
          rfqItemId, productId, sku, description, unit, quantity, unitPrice, taxRate,
          discountPercent: s.items.find((i) => i.sku === sku)?.discount ?? 0,
        })),
        charges: [{ label: "Freight", amount: 1500, taxRate: 18 }],
      });
      if (saved.current.totals.unpricedLines) throw new Error(`${s.company}: a quote line has no price`);
      if (s.stage === "draft") return;
      const body = { updatedAt: saved.current.updatedAt };
      if (s.stage === "pending_approval") return void (await call(who, "POST", `/v1/quotes/${created.id}/submit`, body));
      await call(who, "POST", `/v1/quotes/${created.id}/issue`, body);
      const { draft } = await call<{ draft: { version: number; to: string[]; subject: string; message: string } }>(who, "GET", `/v1/quotes/${created.id}/emails`);
      const { version, to, subject, message } = draft;
      await call(who, "POST", `/v1/quotes/${created.id}/emails`, { requestId: randomUUID(), version, to, subject, message });
    }
  } catch (err) {
    // Only what this run created, so the same account can try again.
    await db.delete(organizations).where(eq(organizations.id, organizationId));
    await db.delete(memberships).where(inArray(memberships.userId, [people.rep.id, people.approver.id]));
    log("Something failed, so the unfinished demo workspace was removed.");
    throw err;
  } finally {
    await app.close();
  }
}
