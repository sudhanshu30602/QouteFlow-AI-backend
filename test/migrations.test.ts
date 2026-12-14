import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEMO_ORG_ID } from "../src/db/client.js";
import { organizations } from "../src/db/schema.js";
import { createTestDb } from "./helpers/db.js";

describe("migrations", () => {
  let t: Awaited<ReturnType<typeof createTestDb>>;
  beforeAll(async () => {
    t = await createTestDb();
  });
  afterAll(() => t.close());

  it("seed the demo organization", async () => {
    const rows = await t.db.select().from(organizations);
    expect(rows.map((r) => r.id)).toContain(DEMO_ORG_ID);
  });

  it("enable row level security on every table", async () => {
    const res = await t.db.execute<{ relname: string; relrowsecurity: boolean }>(
      sql`select relname, relrowsecurity from pg_class
          where relnamespace = 'public'::regnamespace and relkind = 'r'`,
    );
    const rows = (res as unknown as { rows: { relname: string; relrowsecurity: boolean }[] }).rows;
    expect(rows.length).toBeGreaterThanOrEqual(4);
    for (const r of rows) expect(r.relrowsecurity, r.relname).toBe(true);
  });
});
