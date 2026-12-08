import { createClient } from "./connection.ts";

export const CLEAR_PREVIEW_CREDENTIALS = [
  "delete from session",
  "delete from verification",
  "delete from device_code",
  "delete from apikey",
  `update account set
     access_token = null, refresh_token = null, id_token = null,
     access_token_expires_at = null, refresh_token_expires_at = null,
     password = null`,
];

export async function clearPreviewCredentials(connectionString: string): Promise<void> {
  const client = createClient({ connectionString });
  await client.connect();
  try {
    await client.query("begin");
    try {
      for (const statement of CLEAR_PREVIEW_CREDENTIALS) await client.query(statement);
      await client.query("commit");
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      throw error;
    }
  } finally {
    await client.end();
  }
}

if (import.meta.main) {
  if (process.env.VERCEL_ENV !== "preview") {
    console.log("preview credentials left alone: not a preview build");
  } else {
    const connectionString = process.env.DATABASE_URL_UNPOOLED;
    if (!connectionString) {
      throw new Error(
        "DATABASE_URL_UNPOOLED is not set; it must be a direct Postgres connection URL.",
      );
    }
    await clearPreviewCredentials(connectionString);
    console.log("preview credentials cleared");
  }
}
