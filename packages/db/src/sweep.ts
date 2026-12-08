import { and, asc, eq, inArray, lte, or, sql } from "drizzle-orm";
import { type Transaction, tryWithCoordinationLock, withCoordinationRead } from "./coordination.ts";
import type { Db } from "./index.ts";
import {
  abandonedAt,
  claimedBy,
  leaseExpired,
  materializeSessionStatus,
  releaseClaims,
} from "./lifecycle.ts";
import { SESSION_ABANDONED_AFTER_MS, SESSION_STALE_AFTER_MS } from "./liveness.ts";
import { agentSession } from "./schema/coordination.ts";

export interface SweepOptions {
  projectBatch: number;
  sessionBatch: number;
  deadline: Date;
  now?: () => Date;
}

export interface SweepResult {
  projectsSwept: number;
  projectsSkipped: number;
  sessionsStale: number;
  sessionsAbandoned: number;
  claimsReleased: number;
  moreWork: boolean;
}

function dueWork(now: Date) {
  const staleBefore = new Date(now.getTime() - SESSION_STALE_AFTER_MS);
  const abandonedBefore = new Date(now.getTime() - SESSION_ABANDONED_AFTER_MS);
  return sql`(
    exists (
      select 1 from agent_session s
      where s.project_id = p.id and (
        (s.status in ('active', 'idle') and s.last_heartbeat_at <= ${staleBefore})
        or (s.status = 'stale' and s.last_heartbeat_at <= ${abandonedBefore})
      )
    )
    or exists (select 1 from task t where t.project_id = p.id and t.lease_expires_at <= ${now})
  )`;
}

async function sweepProject(
  tx: Transaction,
  now: Date,
  projectId: string,
  limit: number,
): Promise<Omit<SweepResult, "projectsSwept" | "projectsSkipped">> {
  const staleBefore = new Date(now.getTime() - SESSION_STALE_AFTER_MS);
  const abandonedBefore = new Date(now.getTime() - SESSION_ABANDONED_AFTER_MS);
  const due = await tx
    .select()
    .from(agentSession)
    .where(
      and(
        eq(agentSession.projectId, projectId),
        or(
          and(
            inArray(agentSession.status, ["active", "idle"]),
            lte(agentSession.lastHeartbeatAt, staleBefore),
          ),
          and(eq(agentSession.status, "stale"), lte(agentSession.lastHeartbeatAt, abandonedBefore)),
        ),
      ),
    )
    .orderBy(asc(agentSession.lastHeartbeatAt), asc(agentSession.id))
    .limit(limit + 1);

  let sessionsStale = 0;
  let sessionsAbandoned = 0;
  let claimBudget = limit;
  let visited = 0;
  for (const session of due.slice(0, limit)) {
    if (claimBudget === 0) break;
    visited++;
    const steps = await materializeSessionStatus(tx, now, session);
    if (steps.includes("stale")) sessionsStale++;
    if (steps.includes("abandoned")) {
      sessionsAbandoned++;
      const released = await releaseClaims(tx, {
        projectId,
        now,
        where: claimedBy(session.id),
        reason: "session_abandoned",
        actor: { kind: "system" },
        effectiveAt: abandonedAt(session),
        limit: claimBudget,
      });
      claimBudget -= released.length;
    }
  }

  if (claimBudget > 0) {
    const expired = await releaseClaims(tx, {
      projectId,
      now,
      where: leaseExpired(now),
      reason: "lease_expired",
      actor: { kind: "system" },
      limit: claimBudget,
    });
    claimBudget -= expired.length;
  }

  await tx.execute(sql`update project set coordination_swept_at = ${now} where id = ${projectId}`);
  return {
    sessionsStale,
    sessionsAbandoned,
    claimsReleased: limit - claimBudget,
    moreWork: due.length > visited || claimBudget === 0,
  };
}

export async function sweepCoordination(db: Db, options: SweepOptions): Promise<SweepResult> {
  const clock = options.now ?? (() => new Date());
  const result: SweepResult = {
    projectsSwept: 0,
    projectsSkipped: 0,
    sessionsStale: 0,
    sessionsAbandoned: 0,
    claimsReleased: 0,
    moreWork: false,
  };
  const scanNow = await withCoordinationRead(db, async ({ now }) => now);
  const candidates = await db.execute<{ id: string }>(sql`
    select p.id from project p
    where ${dueWork(scanNow)}
    order by p.coordination_swept_at asc nulls first, p.id asc
    limit ${options.projectBatch + 1}
  `);
  const projectIds = candidates.rows.map((row) => row.id);
  if (projectIds.length > options.projectBatch) result.moreWork = true;

  for (const projectId of projectIds.slice(0, options.projectBatch)) {
    if (clock().getTime() >= options.deadline.getTime()) {
      result.moreWork = true;
      break;
    }
    const attempt = await tryWithCoordinationLock(db, projectId, ({ tx, now }) =>
      sweepProject(tx, now, projectId, options.sessionBatch),
    );
    if (!attempt.acquired) {
      result.projectsSkipped++;
      result.moreWork = true;
      continue;
    }
    result.projectsSwept++;
    result.sessionsStale += attempt.result.sessionsStale;
    result.sessionsAbandoned += attempt.result.sessionsAbandoned;
    result.claimsReleased += attempt.result.claimsReleased;
    if (attempt.result.moreWork) result.moreWork = true;
  }
  return result;
}
