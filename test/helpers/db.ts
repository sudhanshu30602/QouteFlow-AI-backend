import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import type { Db } from "../../src/db/client.js";
import * as schema from "../../src/db/schema.js";

// Supabase keeps extensions in their own schema and has it on the search path (a session setting).
const SEARCH_PATH = "set search_path to public, extensions;";

/** An empty database with all real migrations applied, built once per test file. */
let migrated: Promise<Blob | File> | undefined;
async function buildMigrated() {
  const client = new PGlite({ extensions: { vector } });
  await client.exec(`create schema extensions; ${SEARCH_PATH}`);
  await migrate(drizzle(client, { schema }), { migrationsFolder: "./drizzle" });
  const dump = await client.dumpDataDir("none");
  await client.close();
  return dump;
}

/** Fresh in-memory Postgres for one test: its own copy of the migrated database. No network, no Supabase. */
export async function createTestDb() {
  const client = new PGlite({ extensions: { vector }, loadDataDir: await (migrated ??= buildMigrated()) });
  await client.exec(SEARCH_PATH);
  const db = drizzle(client, { schema });
  return { db: db as unknown as Db, close: () => client.close() };
}
