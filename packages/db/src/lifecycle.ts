import { and, eq, inArray, isNull, lte, or, type SQL, sql } from "drizzle-orm";
import type { Transaction } from "./coordination.ts";
import { type EventPayloads, insertEvent } from "./event.ts";
import {
  effectiveSessionStatus,
  liveSessionCondition,
  SESSION_ABANDONED_AFTER_MS,
  SESSION_STALE_AFTER_MS,
} from "./liveness.ts";
import { type Actor, type Principal, samePrincipal, sessionOwner } from "./principal.ts";
import {
  type AgentSession,
  agentSession,
  type SessionStatus,
  task,
} from "./schema/coordination.ts";

export type SessionState = AgentSession & { effectiveStatus: SessionStatus };

export function sessionState(row: AgentSession, now: Date): SessionState {
  return { ...row, effectiveStatus: effectiveSessionStatus(row, now) };
}

export type NotFound = { status: "not_found" };
export type Forbidden = { status: "forbidden" };
export type Conflict = { status: "conflict"; message: string };

export const notFound: NotFound = { status: "not_found" };
export const forbidden: Forbidden = { status: "forbidden" };
export function conflict(message: string): Conflict {
  return { status: "conflict", message };
}

export const MAX_CONFLICT_INTENT_LENGTH = 200;

export function claimConflictMessage(holder: { sessionId: string; intent: string }): string {
  const codePoints = [...holder.intent];
  const intent =
    codePoints.length > MAX_CONFLICT_INTENT_LENGTH
      ? `${codePoints.slice(0, MAX_CONFLICT_INTENT_LENGTH - 1).join("")}…`
      : holder.intent;
  return `The Task is claimed by Session ${holder.sessionId} (intent: ${JSON.stringify(intent)}).`;
}

export function terminalSessionConflict(session: SessionState): Conflict | undefined {
  if (session.effectiveStatus === "ended") {
    return conflict(`Session ${session.id} has ended. Start a new Session.`);
  }
  if (session.effectiveStatus === "abandoned") {
    return conflict(
      `Session ${session.id} is abandoned: it sent no heartbeat for 30 minutes. Start a new Session.`,
    );
  }
  return undefined;
}

export function notLiveSessionConflict(session: SessionState): Conflict | undefined {
  const terminal = terminalSessionConflict(session);
  if (terminal) return terminal;
  if (session.effectiveStatus === "stale") {
    return conflict(
      `Session ${session.id} is stale: it sent no heartbeat for 5 minutes. Heartbeat it, then claim the Task again.`,
    );
  }
  return undefined;
}

export async function loadOwnedSession(
  tx: Transaction,
  projectId: string,
  sessionId: string,
  principal: Principal,
  now: Date,
): Promise<NotFound | Forbidden | { status: "ok"; session: SessionState }> {
  const [row] = await tx
    .select()
    .from(agentSession)
    .where(and(eq(agentSession.id, sessionId), eq(agentSession.projectId, projectId)))
    .limit(1);
  if (!row) return notFound;
  if (!samePrincipal(sessionOwner(row), principal)) return forbidden;
  return { status: "ok", session: sessionState(row, now) };
}

export function staleAt(session: { lastHeartbeatAt: Date }): Date {
  return new Date(session.lastHeartbeatAt.getTime() + SESSION_STALE_AFTER_MS);
}

export function abandonedAt(session: { lastHeartbeatAt: Date }): Date {
  return new Date(session.lastHeartbeatAt.getTime() + SESSION_ABANDONED_AFTER_MS);
}

export function effectiveSessionStatusSql(now: Date): SQL<SessionStatus> {
  const staleBefore = new Date(now.getTime() - SESSION_STALE_AFTER_MS);
  const abandonedBefore = new Date(now.getTime() - SESSION_ABANDONED_AFTER_MS);
  return sql<SessionStatus>`case
    when ${agentSession.status} in ('ended', 'abandoned') then ${agentSession.status}
    when ${agentSession.lastHeartbeatAt} <= ${abandonedBefore} then 'abandoned'
    when ${agentSession.lastHeartbeatAt} <= ${staleBefore} then 'stale'
    else ${agentSession.status} end`;
}

export async function materializeSessionStatus(
  tx: Transaction,
  now: Date,
  session: AgentSession,
): Promise<SessionStatus[]> {
  const target = effectiveSessionStatus(session, now);
  if (target === session.status || (target !== "stale" && target !== "abandoned")) return [];
  const [updated] = await tx
    .update(agentSession)
    .set({
      status: target,
      endedAt: target === "abandoned" ? abandonedAt(session) : null,
      updatedAt: now,
    })
    .where(and(eq(agentSession.id, session.id), eq(agentSession.status, session.status)))
    .returning({ id: agentSession.id });
  if (!updated) return [];

  const steps: { from: SessionStatus; to: "stale" | "abandoned"; at: Date }[] = [];
  if (session.status !== "stale") {
    steps.push({ from: session.status, to: "stale", at: staleAt(session) });
  }
  if (target === "abandoned") {
    steps.push({ from: "stale", to: "abandoned", at: abandonedAt(session) });
  }
  for (const step of steps) {
    await insertEvent(tx, {
      projectId: session.projectId,
      type: "session.status_changed",
      payload: { from: step.from, to: step.to },
      actor: { kind: "system" },
      sessionId: session.id,
      now,
      effectiveAt: step.at,
    });
  }
  return steps.map((step): SessionStatus => step.to);
}

export interface ReleasedClaim {
  taskId: string;
  planId: string;
  sessionId: string;
}

export async function releaseClaims(
  tx: Transaction,
  input: {
    projectId: string;
    now: Date;
    where: SQL;
    reason: EventPayloads["task.released"]["reason"];
    actor: Actor;
    effectiveAt?: Date;
    limit?: number;
  },
): Promise<ReleasedClaim[]> {
  const { projectId, now } = input;
  const query = tx
    .select({
      id: task.id,
      planId: task.planId,
      sessionId: task.claimedBySessionId,
      leaseExpiresAt: task.leaseExpiresAt,
    })
    .from(task)
    .where(and(eq(task.projectId, projectId), input.where))
    .orderBy(task.leaseExpiresAt, task.id);
  const claims = await (input.limit === undefined ? query : query.limit(input.limit));
  if (claims.length === 0) return [];

  await tx
    .update(task)
    .set({ claimedBySessionId: null, claimedAt: null, leaseExpiresAt: null, updatedAt: now })
    .where(
      and(
        eq(task.projectId, projectId),
        inArray(
          task.id,
          claims.map((claim) => claim.id),
        ),
      ),
    );

  const released: ReleasedClaim[] = [];
  for (const claim of claims) {
    if (claim.sessionId === null || claim.leaseExpiresAt === null) continue;
    const expired = claim.leaseExpiresAt.getTime() <= now.getTime();
    await insertEvent(tx, {
      projectId,
      type: "task.released",
      payload: { reason: expired ? "lease_expired" : input.reason },
      actor: expired ? { kind: "system" } : input.actor,
      planId: claim.planId,
      taskId: claim.id,
      sessionId: claim.sessionId,
      now,
      effectiveAt: expired ? claim.leaseExpiresAt : (input.effectiveAt ?? now),
    });
    released.push({ taskId: claim.id, planId: claim.planId, sessionId: claim.sessionId });
  }
  return released;
}

export function claimableCondition(now: Date): SQL {
  return or(
    isNull(task.claimedBySessionId),
    lte(task.leaseExpiresAt, now),
    sql`not exists (select 1 from ${agentSession} where ${agentSession.id} = ${task.claimedBySessionId} and ${liveSessionCondition(now)})`,
  ) as SQL;
}

export function claimedBy(sessionId: string): SQL {
  return eq(task.claimedBySessionId, sessionId);
}

export function leaseExpired(now: Date): SQL {
  return lte(task.leaseExpiresAt, now);
}
