/**
 * Applies pending migrations from ./drizzle. Usage: npm run db:migrate
 *
 * Safety guard: refuses to run if the public schema contains tables this app
 * doesn't own, which usually means DATABASE_URL points at the wrong project.
 * Override only on purpose with --allow-foreign-tables.
 */
import { getTableName, is } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { PgTable } from "drizzle-orm/pg-core";
import postgres from "postgres";
import { loadEnv } from "../env.js";
import * as schema from "./schema.js";

const env = loadEnv();
const ownTables = new Set(
  Object.values(schema as Record<string, unknown>)
    .filter((v): v is PgTable => is(v, PgTable))
    .map((t) => getTableName(t)),
);
const client = postgres(env.DATABASE_URL, { max: 1 });

try {
  const host = new URL(env.DATABASE_URL);
  console.log(`Target: ${host.username.split(".")[1] ?? host.username}@${host.hostname}`);

  const rows = await client<{ relname: string }[]>`
    select relname from pg_class
    where relnamespace = 'public'::regnamespace and relkind = 'r'`;
  const foreign = rows.map((r) => r.relname).filter((t) => !ownTables.has(t));
  if (foreign.length && !process.argv.includes("--allow-foreign-tables")) {
    console.error(
      `Refusing to migrate: public schema has tables this app does not own:\n  ${foreign.join(", ")}\n` +
        "Check DATABASE_URL points at the QuoteFlow project.",
    );
    process.exitCode = 1;
  } else {
    await migrate(drizzle(client), { migrationsFolder: "./drizzle" });
    console.log("Migrations applied.");
  }
} finally {
  await client.end();
}
