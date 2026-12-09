import { connection } from "next/server";
import { readCronSecret } from "../../../../env";
import { createCronHandler } from "../../../../server/cron";
import { getDb } from "../../../../server/db";

const handle = createCronHandler({
  cronSecret: () => readCronSecret(),
  db: getDb,
});

export async function GET(request: Request): Promise<Response> {
  await connection();
  return handle(request);
}
