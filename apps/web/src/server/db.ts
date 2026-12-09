import { createDb, createPool, type Db } from "@hivemind/db";
import { attachDatabasePool } from "@vercel/functions";
import { env } from "../env";

let db: Db | undefined;

export function getDb(): Db {
  if (!db) {
    const pool = createPool({ connectionString: env.DATABASE_URL });
    attachDatabasePool(pool);
    db = createDb(pool);
  }
  return db;
}
