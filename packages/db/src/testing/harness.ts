import { randomUUID } from "node:crypto";
import type pg from "pg";
import { describe, it } from "vitest";
import { createClient, createPool } from "../connection.ts";
import { createDb, type Db } from "../index.ts";
import { runMigrations } from "../migrate.ts";

const testDatabaseUrl = process.env.TEST_DATABASE_URL || undefined;
const inCi = Boolean(process.env.CI) && process.env.CI !== "false" && process.env.CI !== "0";

export interface TestDatabase {
  pool: pg.Pool;
  db: Db;
  url: string;
  drop: () => Promise<void>;
}

export async function createTestDatabase({ migrate = true } = {}): Promise<TestDatabase> {
  if (!testDatabaseUrl) {
    throw new Error("TEST_DATABASE_URL is not set.");
  }
  const name = `hivemind_test_${randomUUID().replaceAll("-", "")}`;
  const url = new URL(testDatabaseUrl);
  url.pathname = `/${name}`;

  await withAdminClient((client) => client.query(`create database "${name}"`));
  try {
    if (migrate) await runMigrations(url.toString());
  } catch (error) {
    await dropDatabase(name);
    throw error;
  }

  const pool = createPool({ connectionString: url.toString() });
  return {
    pool,
    db: createDb(pool),
    url: url.toString(),
    drop: async () => {
      await pool.end();
      await dropDatabase(name);
    },
  };
}

export function describeDb(name: string, fn: () => void): void {
  if (testDatabaseUrl) {
    describe(name, fn);
  } else if (inCi) {
    describe(name, () => {
      it("requires TEST_DATABASE_URL in CI", () => {
        throw new Error("TEST_DATABASE_URL must be set when CI is set.");
      });
    });
  } else {
    process.stderr.write(`Skipping "${name}": TEST_DATABASE_URL is not set.\n`);
    describe.skip(name, fn);
  }
}

async function dropDatabase(name: string): Promise<void> {
  await withAdminClient(async (client) => {
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
      const result = await client.query<{ count: string }>(
        "select count(*) from pg_stat_activity where datname = $1",
        [name],
      );
      if (Number(result.rows[0]?.count) === 0) break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    await client.query(`drop database if exists "${name}" with (force)`);
  });
}

async function withAdminClient<T>(fn: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = createClient({ connectionString: testDatabaseUrl });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}
