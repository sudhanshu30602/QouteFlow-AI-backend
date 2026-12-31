import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it } from "vitest";
import { memberships, organizations, quotes, rfqs } from "../src/db/schema.js";
import { getDashboard } from "../src/dashboard/service.js";
import { seedDemo } from "../src/demo/seed.js";
import { fakeExtractor, fakeMatcher, sampleRfq } from "./helpers/app.js";
import { createTestDb } from "./helpers/db.js";

const user = { id: "77777777-7777-4777-8777-777777777777", email: "demo@example.com" };
const catalogueCsv = readFileSync("evals/matching/catalogue.csv", "utf8");
let t: Awaited<ReturnType<typeof createTestDb>>;
beforeEach(async () => {
  t = await createTestDb();
});
afterEach(() => t.close());

const seed = (extractor = fakeExtractor(() => ({ ...sampleRfq, missingInfo: ["How many?"] }))) =>
  seedDemo({ db: t.db, extractor, matcher: fakeMatcher(), user, catalogueCsv, embedPauseMs: 0 });

it("creates one RFQ for every stage, and refuses a second workspace for the same account", async () => {
  const { organizationId } = await seed();
  const d = await getDashboard(t.db, organizationId, user.id);
  expect(d.rfqs).toMatchObject({ open: 6, unassigned: 1 });
  expect(Object.fromEntries(d.quotes.map((q) => [q.status, q.count]))).toEqual({ draft: 1, pending_approval: 1, approved: 0, issued: 1 });
  expect(d.results).toMatchObject({ won: 1, lost: 1, wonAmounts: [{ currency: "INR", count: 1 }] });
  expect(d.followUps).toMatchObject({ overdue: 1, today: 1 });
  await expect(seed()).rejects.toThrow("already has a workspace");
});

it("removes only its own unfinished workspace when something fails", async () => {
  const before = await t.db.select().from(organizations);
  let calls = 0;
  await expect(seed(fakeExtractor(() => (++calls > 3 ? new Error("AI down") : sampleRfq)))).rejects.toThrow("502");
  expect(await t.db.select().from(organizations)).toEqual(before);
  for (const table of [memberships, rfqs, quotes]) expect(await t.db.select().from(table)).toEqual([]);
});
