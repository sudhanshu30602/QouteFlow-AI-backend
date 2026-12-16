import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema.js";

/** Any Drizzle Postgres database with our schema (postgres-js in prod, PGlite in tests). */
export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

/** Seeded by migration 0001. Replaced by the caller's organization once auth lands (B6). */
export const DEMO_ORG_ID = "00000000-0000-4000-8000-000000000001";

export function createDb(url: string) {
  // Supabase session pooler (port 5432) supports prepared statements.
  const client = postgres(url, { max: 5, idle_timeout: 20 });
  const db = drizzle(client, { schema });
  return { db: db as Db, close: () => client.end({ timeout: 5 }) };
}
