import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import type { Db } from "../../src/db/client.js";
import * as schema from "../../src/db/schema.js";

/** Fresh in-memory Postgres with all real migrations applied. No network, no Supabase. */
export async function createTestDb() {
  const client = new PGlite({ extensions: { vector } });
  // Supabase keeps extensions in their own schema and has it on the search path.
  await client.exec("create schema extensions; set search_path to public, extensions;");
  const db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder: "./drizzle" });
  return { db: db as unknown as Db, close: () => client.close() };
}
