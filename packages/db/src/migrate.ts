import path from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { createClient } from "./connection.ts";

export const migrationsFolder = path.join(import.meta.dirname, "..", "migrations");

export const MIGRATION_LOCK_KEY = "7264193851066320745";

export async function runMigrations(connectionString: string): Promise<void> {
  const client = createClient({ connectionString });
  await client.connect();
  try {
    await client.query("select pg_advisory_lock($1::bigint)", [MIGRATION_LOCK_KEY]);
    try {
      await migrate(drizzle({ client, casing: "snake_case" }), { migrationsFolder });
    } finally {
      await client.query("select pg_advisory_unlock($1::bigint)", [MIGRATION_LOCK_KEY]);
    }
  } finally {
    await client.end();
  }
}

if (import.meta.main) {
  const connectionString = process.env.DATABASE_URL_UNPOOLED;
  if (!connectionString) {
    throw new Error(
      "DATABASE_URL_UNPOOLED is not set; it must be a direct Postgres connection URL.",
    );
  }
  await runMigrations(connectionString);
  console.log("migrations applied");
}
