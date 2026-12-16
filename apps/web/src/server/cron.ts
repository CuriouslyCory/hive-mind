import { createHash, timingSafeEqual } from "node:crypto";
import { type Db, type SweepResult, sweepCoordination } from "@hivemind/db";
import { bearerToken } from "./api/principal";
import { refreshProjectAccess } from "./dashboard/project-access";

export const CRON_SWEEP_LIMITS = {
  projectBatch: 50,
  sessionBatch: 100,
  budgetMs: 20_000,
} as const;

export interface CronDeps {
  cronSecret: () => string | undefined;
  db: () => Db;
}

function json(body: unknown, status: number): Response {
  return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}

function sameSecret(given: string, expected: string): boolean {
  const digest = (value: string) => createHash("sha256").update(value, "utf8").digest();
  return timingSafeEqual(digest(given), digest(expected));
}

export function createCronHandler(deps: CronDeps): (request: Request) => Promise<Response> {
  return async (request) => {
    const authorization = request.headers.get("authorization");
    try {
      const token = bearerToken(authorization);
      const secret = deps.cronSecret();
      if (!secret) {
        console.error(
          "/api/cron/coordination: CRON_SECRET is not set or not valid; refusing to run.",
        );
        return json({ error: "Cron is not configured." }, 500);
      }
      if (token === null || !sameSecret(token, secret)) {
        return json({ error: "Unauthorized." }, 401);
      }
      const db = deps.db();
      const result: SweepResult = await sweepCoordination(db, {
        projectBatch: CRON_SWEEP_LIMITS.projectBatch,
        sessionBatch: CRON_SWEEP_LIMITS.sessionBatch,
        deadline: new Date(Date.now() + CRON_SWEEP_LIMITS.budgetMs),
      });
      await refreshProjectAccess(db);
      return json(result, 200);
    } catch (error) {
      console.error("/api/cron/coordination failed:", error);
      return json({ error: "Sweep failed." }, 500);
    }
  };
}
