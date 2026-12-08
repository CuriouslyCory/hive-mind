import { execFileSync } from "node:child_process";
import pg from "pg";
import { e2eDatabaseUrl } from "./e2e-env";

export default async function globalSetup() {
  const databaseUrl = new URL(e2eDatabaseUrl());
  const name = databaseUrl.pathname.slice(1);
  if (!/^hivemind_e2e_[0-9a-f]{32}$/.test(name)) {
    throw new Error("E2E_DATABASE_URL must name a hivemind_e2e_ database.");
  }
  const admin = new URL(process.env.TEST_DATABASE_URL ?? "");

  const dropDatabase = () =>
    withClient(admin, (client) => client.query(`drop database if exists "${name}" with (force)`));

  await withClient(admin, (client) => client.query(`create database "${name}"`));
  try {
    execFileSync("pnpm", ["--filter", "@hivemind/db", "db:migrate"], {
      env: { ...process.env, DATABASE_URL_UNPOOLED: databaseUrl.toString() },
      stdio: "inherit",
    });
  } catch (error) {
    await dropDatabase().catch((dropError: unknown) => {
      console.error(`could not drop ${name}:`, dropError);
    });
    throw error;
  }

  return async () => {
    await dropDatabase();
  };
}

async function withClient<T>(url: URL, fn: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: url.toString() });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}
