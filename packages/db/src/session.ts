import { and, asc, desc, eq, gt, inArray, type SQL, sql } from "drizzle-orm";
import {
  type CoordinationContext,
  withAuthorizedCoordinationLock,
  withCoordinationRead,
} from "./coordination.ts";
import { createOnce } from "./creation.ts";
import { insertEvent, type SessionUpdateField } from "./event.ts";
import { creationFingerprint, sha256Hex } from "./fingerprint.ts";
import type { Db } from "./index.ts";
import {
  abandonedAt,
  type Conflict,
  claimedBy,
  conflict,
  effectiveSessionStatusSql,
  type Forbidden,
  leaseExpired,
  loadOwnedSession,
  materializeSessionStatus,
  type NotFound,
  notFound,
  releaseClaims,
  type SessionState,
  sessionState,
  terminalSessionConflict,
} from "./lifecycle.ts";
import { CLAIM_LEASE_MS, isSessionLive } from "./liveness.ts";
import { type Principal, sessionOwnerColumns } from "./principal.ts";
import {
  type AgentSession,
  agentSession,
  plan,
  type SessionStatus,
  type Task,
  task,
} from "./schema/coordination.ts";

export type SessionResult<T> = ({ status: "ok" } & T) | NotFound | Forbidden | Conflict;

export interface SessionMetadata {
  machine: string | null;
  gitBranch: string | null;
  gitCommit: string | null;
  worktreePath: string | null;
}

export interface StartSessionInput extends SessionMetadata {
  projectId: string;
  id: string;
  principal: Principal;
  agent: string;
  intent: string;
}

export type StartSessionOutcome =
  | { status: "ok"; session: SessionState; created: boolean }
  | NotFound
  | Conflict;

export async function startSession(db: Db, input: StartSessionInput): Promise<StartSessionOutcome> {
  const fingerprint = creationFingerprint({
    agent: input.agent,
    intent: input.intent,
    machine: input.machine,
    gitBranch: input.gitBranch,
    gitCommit: input.gitCommit,
    worktreePath: input.worktreePath,
  });
  return withAuthorizedCoordinationLock(db, input, async ({ tx, now }) => {
    const outcome = await createOnce(
      tx,
      {
        kind: "session",
        projectId: input.projectId,
        id: input.id,
        principal: input.principal,
        fingerprint,
      },
      async (savepoint) => {
        const [row] = await savepoint
          .insert(agentSession)
          .values({
            id: input.id,
            projectId: input.projectId,
            ...sessionOwnerColumns(input.principal),
            status: "active",
            agent: input.agent,
            intent: input.intent,
            machine: input.machine,
            gitBranch: input.gitBranch,
            gitCommit: input.gitCommit,
            worktreePath: input.worktreePath,
            lastHeartbeatAt: now,
            creationFingerprint: fingerprint,
            createdAt: now,
            updatedAt: now,
          })
          .returning();
        if (!row) throw new Error("agent_session insert returned no row");
        await insertEvent(savepoint, {
          projectId: input.projectId,
          type: "session.started",
          payload: { agent: row.agent, intent: row.intent },
          actor: { ...input.principal, sessionId: row.id },
          sessionId: row.id,
          now,
        });
        return row;
      },
    );
    switch (outcome.status) {
      case "created":
      case "replay":
        return {
          status: "ok",
          session: sessionState(outcome.row, now),
          created: outcome.status === "created",
        };
      case "conflict":
        return conflict(`Session id ${input.id} is already used by another request.`);
      case "not_found":
        return notFound;
    }
  });
}

export interface OwnedSessionRef {
  projectId: string;
  sessionId: string;
  principal: Principal;
}

export interface UpdateSessionInput extends OwnedSessionRef {
  changes: Partial<
    Omit<SessionMetadata, "worktreePath"> & {
      agent: string;
      intent: string;
      checkpoint: string;
      activityCount: number;
      status: "active" | "idle";
    }
  >;
}

export async function updateSession(
  db: Db,
  input: UpdateSessionInput,
): Promise<SessionResult<{ session: SessionState; changed: boolean }>> {
  return withAuthorizedCoordinationLock(db, input, async ({ tx, now }) => {
    const loaded = await loadOwnedSession(
      tx,
      input.projectId,
      input.sessionId,
      input.principal,
      now,
    );
    if (loaded.status !== "ok") return loaded;
    const { session } = loaded;
    const terminal = terminalSessionConflict(session);
    if (terminal) return terminal;
    if (input.changes.status !== undefined && session.effectiveStatus === "stale") {
      return conflict(
        `Session ${session.id} is stale: it sent no heartbeat for 5 minutes. Heartbeat it, then change its status.`,
      );
    }

    const changes: Partial<Pick<AgentSession, keyof UpdateSessionInput["changes"]>> = {};
    const fields: SessionUpdateField[] = [];
    for (const key of SESSION_UPDATE_KEYS) {
      const value = input.changes[key];
      if (value !== undefined && value !== session[key]) {
        Object.assign(changes, { [key]: value });
        fields.push(key === "machine" ? "hostname" : key);
      }
    }
    if (Object.keys(changes).length === 0) return { status: "ok", session, changed: false };

    const [row] = await tx
      .update(agentSession)
      .set({
        ...changes,
        checkpointAt: changes.checkpoint !== undefined ? now : undefined,
        updatedAt: now,
      })
      .where(eq(agentSession.id, session.id))
      .returning();
    if (!row) throw new Error("agent_session update returned no row");
    await insertEvent(tx, {
      projectId: input.projectId,
      type: "session.updated",
      payload: { fields },
      actor: { ...input.principal, sessionId: session.id },
      sessionId: session.id,
      now,
    });
    return { status: "ok", session: sessionState(row, now), changed: true };
  });
}

const SESSION_UPDATE_KEYS = [
  "agent",
  "intent",
  "machine",
  "gitBranch",
  "gitCommit",
  "checkpoint",
  "activityCount",
  "status",
] as const satisfies readonly (keyof UpdateSessionInput["changes"])[];

export type PlanRef = { id: string } | { number: number };

export interface AttachSessionInput extends OwnedSessionRef {
  plan: PlanRef | null;
  taskId?: string | null;
}

export async function attachSession(
  db: Db,
  input: AttachSessionInput,
): Promise<SessionResult<{ session: SessionState; changed: boolean }>> {
  return withAuthorizedCoordinationLock(db, input, async ({ tx, now }) => {
    const loaded = await loadOwnedSession(
      tx,
      input.projectId,
      input.sessionId,
      input.principal,
      now,
    );
    if (loaded.status !== "ok") return loaded;
    const { session } = loaded;
    const terminal = terminalSessionConflict(session);
    if (terminal) return terminal;

    let planId: string | null = null;
    let taskId: string | null = null;
    if (input.plan !== null) {
      const [found] = await tx
        .select({ id: plan.id })
        .from(plan)
        .where(
          and(
            eq(plan.projectId, input.projectId),
            "id" in input.plan ? eq(plan.id, input.plan.id) : eq(plan.number, input.plan.number),
          ),
        )
        .limit(1);
      if (!found) return notFound;
      planId = found.id;
      if (input.taskId) {
        const [foundTask] = await tx
          .select({ id: task.id })
          .from(task)
          .where(
            and(
              eq(task.id, input.taskId),
              eq(task.planId, planId),
              eq(task.projectId, input.projectId),
            ),
          )
          .limit(1);
        if (!foundTask) return notFound;
        taskId = foundTask.id;
      }
    } else if (input.taskId) {
      return notFound;
    }

    return setSessionFocus({ tx, now }, input, session, planId, taskId);
  });
}

export async function setSessionFocus(
  { tx, now }: CoordinationContext,
  input: OwnedSessionRef,
  session: SessionState,
  planId: string | null,
  taskId: string | null,
): Promise<{ status: "ok"; session: SessionState; changed: boolean }> {
  if (session.attachedPlanId === planId && session.attachedTaskId === taskId) {
    return { status: "ok", session, changed: false };
  }
  const [row] = await tx
    .update(agentSession)
    .set({ attachedPlanId: planId, attachedTaskId: taskId, updatedAt: now })
    .where(eq(agentSession.id, session.id))
    .returning();
  if (!row) throw new Error("agent_session update returned no row");
  await insertEvent(tx, {
    projectId: input.projectId,
    type: "session.attached",
    payload: { previousPlanId: session.attachedPlanId, previousTaskId: session.attachedTaskId },
    actor: { ...input.principal, sessionId: session.id },
    planId,
    taskId,
    sessionId: session.id,
    now,
  });
  return { status: "ok", session: sessionState(row, now), changed: true };
}

export interface CollectionGenerationState {
  collectionId: string | null;
  collectionExpectedBatches: number | null;
  collectionPathCount: number | null;
  collectionContentHash: string | null;
  collectionOmittedPathCount: number | null;
  collectionComplete: boolean;
  scopeHistoryIncomplete: boolean;
}

export function nextCollectionGeneration(
  stored: CollectionGenerationState,
  collectionId: string,
):
  | { newGeneration: true; columns: CollectionGenerationState }
  | { newGeneration: false; columns: null } {
  if (stored.collectionId === collectionId) {
    return { newGeneration: false, columns: null };
  }
  const previousIncomplete = stored.collectionId !== null && !stored.collectionComplete;
  return {
    newGeneration: true,
    columns: {
      collectionId,
      collectionExpectedBatches: null,
      collectionPathCount: null,
      collectionContentHash: null,
      collectionOmittedPathCount: null,
      collectionComplete: false,
      scopeHistoryIncomplete: stored.scopeHistoryIncomplete || previousIncomplete,
    },
  };
}

export interface HeartbeatSessionInput extends OwnedSessionRef {
  collectionId: string;
  sessionStatus?: "active" | "idle";
}

export interface HeartbeatResult {
  session: SessionState;
  previousStatus: SessionStatus;
  renewedTaskIds: string[];
  releasedTaskIds: string[];
  leaseExpiresAt: Date | null;
  collectionId: string;
  newCollection: boolean;
}

export async function heartbeatSession(
  db: Db,
  input: HeartbeatSessionInput,
): Promise<SessionResult<HeartbeatResult>> {
  return withAuthorizedCoordinationLock(db, input, async ({ tx, now }) => {
    const loaded = await loadOwnedSession(
      tx,
      input.projectId,
      input.sessionId,
      input.principal,
      now,
    );
    if (loaded.status !== "ok") return loaded;
    const { session } = loaded;
    const terminal = terminalSessionConflict(session);
    if (terminal) return terminal;
    const previousStatus = session.effectiveStatus;
    const actor = { ...input.principal, sessionId: session.id };

    if (previousStatus === "stale") await materializeSessionStatus(tx, now, session);
    const released = await releaseClaims(tx, {
      projectId: input.projectId,
      now,
      where: and(claimedBy(session.id), leaseExpired(now)) as SQL,
      reason: "lease_expired",
      actor,
    });

    const leaseExpiresAt = new Date(now.getTime() + CLAIM_LEASE_MS);
    const renewed = await tx
      .update(task)
      .set({ leaseExpiresAt, updatedAt: now })
      .where(
        and(
          eq(task.projectId, input.projectId),
          claimedBy(session.id),
          gt(task.leaseExpiresAt, now),
        ),
      )
      .returning({ id: task.id });

    const generation = nextCollectionGeneration(session, input.collectionId);
    const status = input.sessionStatus ?? (previousStatus === "idle" ? "idle" : "active");
    const [row] = await tx
      .update(agentSession)
      .set({ ...generation.columns, status, lastHeartbeatAt: now, updatedAt: now })
      .where(eq(agentSession.id, session.id))
      .returning();
    if (!row) throw new Error("agent_session update returned no row");
    if (row.scopeHistoryIncomplete && !session.scopeHistoryIncomplete) {
      await insertEvent(tx, {
        projectId: input.projectId,
        type: "scope.coverage_lost",
        payload: {
          collectionId: session.collectionId,
          reason: "collection_superseded",
          pathCount: session.collectionPathCount,
        },
        actor,
        sessionId: session.id,
        now,
      });
    }
    await insertEvent(tx, {
      projectId: input.projectId,
      type: "session.heartbeat",
      payload: {
        from: previousStatus,
        to: status,
        renewedClaimCount: renewed.length,
        releasedClaimCount: released.length,
        collectionId: input.collectionId,
      },
      actor,
      sessionId: session.id,
      now,
    });
    return {
      status: "ok",
      session: sessionState(row, now),
      previousStatus,
      renewedTaskIds: renewed.map((claim) => claim.id).sort(),
      releasedTaskIds: released.map((claim) => claim.taskId),
      leaseExpiresAt: renewed.length > 0 ? leaseExpiresAt : null,
      collectionId: input.collectionId,
      newCollection: generation.newGeneration,
    };
  });
}

export interface EndSessionInput extends OwnedSessionRef {
  summary: string;
}

export async function endSession(
  db: Db,
  input: EndSessionInput,
): Promise<SessionResult<{ session: SessionState; changed: boolean; releasedTaskIds: string[] }>> {
  const fingerprint = sha256Hex(input.summary);
  return withAuthorizedCoordinationLock(db, input, async ({ tx, now }) => {
    const loaded = await loadOwnedSession(
      tx,
      input.projectId,
      input.sessionId,
      input.principal,
      now,
    );
    if (loaded.status !== "ok") return loaded;
    const { session } = loaded;

    if (session.summaryFingerprint !== null) {
      return session.summaryFingerprint === fingerprint
        ? { status: "ok", session, changed: false, releasedTaskIds: [] }
        : conflict(`Session ${session.id} already ended with a different summary.`);
    }
    if (session.status === "ended") {
      return conflict(`Session ${session.id} has ended.`);
    }

    const actor = { ...input.principal, sessionId: session.id };
    const abandoned = session.effectiveStatus === "abandoned";
    if (abandoned) await materializeSessionStatus(tx, now, session);
    const released = await releaseClaims(tx, {
      projectId: input.projectId,
      now,
      where: claimedBy(session.id),
      reason: abandoned ? "session_abandoned" : "session_ended",
      actor: abandoned ? { kind: "system" } : actor,
      effectiveAt: abandoned ? abandonedAt(session) : now,
    });

    const [row] = await tx
      .update(agentSession)
      .set({
        summary: input.summary,
        summaryFingerprint: fingerprint,
        updatedAt: now,
        ...(abandoned ? {} : { status: "ended" as const, endedAt: now }),
      })
      .where(eq(agentSession.id, session.id))
      .returning();
    if (!row) throw new Error("agent_session update returned no row");
    await insertEvent(tx, {
      projectId: input.projectId,
      type: "session.ended",
      payload: { from: session.effectiveStatus, summary: input.summary },
      actor,
      planId: session.attachedPlanId,
      taskId: session.attachedTaskId,
      sessionId: session.id,
      now,
    });
    return {
      status: "ok",
      session: sessionState(row, now),
      changed: true,
      releasedTaskIds: released.map((claim) => claim.taskId),
    };
  });
}

export const DEFAULT_PAGE_LIMIT = 50;
export const MAX_PAGE_LIMIT = 100;

export function pageLimit(limit: number | undefined): number {
  if (limit === undefined || !Number.isInteger(limit) || limit < 1) return DEFAULT_PAGE_LIMIT;
  return Math.min(limit, MAX_PAGE_LIMIT);
}

export interface Page<T> {
  items: T[];
  next: string | null;
}

export type InvalidCursor = { status: "invalid_cursor" };

export async function getSession(
  db: Db,
  input: { projectId: string; sessionId: string },
): Promise<{ status: "ok"; session: SessionState } | NotFound> {
  return withCoordinationRead(db, (context) => readSession(context, input));
}

export async function readSession(
  { tx, now }: CoordinationContext,
  input: { projectId: string; sessionId: string },
): Promise<{ status: "ok"; session: SessionState } | NotFound> {
  const [row] = await tx
    .select()
    .from(agentSession)
    .where(and(eq(agentSession.id, input.sessionId), eq(agentSession.projectId, input.projectId)))
    .limit(1);
  return row ? { status: "ok", session: sessionState(row, now) } : notFound;
}

export type SessionListFilter = "live" | "terminal" | SessionStatus;

const FILTER_STATUSES: Record<SessionListFilter, SessionStatus[]> = {
  live: ["active", "idle"],
  terminal: ["ended", "abandoned"],
  active: ["active"],
  idle: ["idle"],
  stale: ["stale"],
  ended: ["ended"],
  abandoned: ["abandoned"],
};

export async function listSessions(
  db: Db,
  input: ListSessionsInput,
): Promise<({ status: "ok" } & Page<SessionState>) | InvalidCursor> {
  return withCoordinationRead(db, (context) => readSessions(context, input));
}

export interface ListSessionsInput {
  projectId: string;
  filter?: SessionListFilter;
  attachedPlanId?: string;
  limit?: number;
  after?: string;
}

export async function readSessions(
  { tx, now }: CoordinationContext,
  input: ListSessionsInput,
): Promise<({ status: "ok" } & Page<SessionState>) | InvalidCursor> {
  const limit = pageLimit(input.limit);
  const conditions: SQL[] = [eq(agentSession.projectId, input.projectId)];
  if (input.attachedPlanId !== undefined) {
    conditions.push(eq(agentSession.attachedPlanId, input.attachedPlanId));
  }
  if (input.filter) {
    conditions.push(inArray(effectiveSessionStatusSql(now), FILTER_STATUSES[input.filter]) as SQL);
  }
  if (input.after !== undefined) {
    const [cursor] = await tx
      .select({ createdAt: agentSession.createdAt, id: agentSession.id })
      .from(agentSession)
      .where(and(eq(agentSession.id, input.after), eq(agentSession.projectId, input.projectId)))
      .limit(1);
    if (!cursor) return { status: "invalid_cursor" };
    conditions.push(
      sql`(${agentSession.createdAt}, ${agentSession.id}) < (select created_at, id from agent_session where id = ${cursor.id})`,
    );
  }
  const rows = await tx
    .select()
    .from(agentSession)
    .where(and(...conditions))
    .orderBy(desc(agentSession.createdAt), desc(agentSession.id))
    .limit(limit + 1);
  const items = rows.slice(0, limit).map((row) => sessionState(row, now));
  return {
    status: "ok",
    items,
    next: rows.length > limit ? (items.at(-1)?.id ?? null) : null,
  };
}

export async function listSessionClaims(
  db: Db,
  input: { projectId: string; sessionId: string; limit?: number; after?: string },
): Promise<({ status: "ok" } & Page<Task>) | NotFound | InvalidCursor> {
  const limit = pageLimit(input.limit);
  return withCoordinationRead(db, async ({ tx, now }) => {
    const [session] = await tx
      .select()
      .from(agentSession)
      .where(and(eq(agentSession.id, input.sessionId), eq(agentSession.projectId, input.projectId)))
      .limit(1);
    if (!session) return notFound;
    if (!isSessionLive(session, now)) return { status: "ok", items: [], next: null };

    const conditions: SQL[] = [
      eq(task.projectId, input.projectId),
      claimedBy(session.id),
      gt(task.leaseExpiresAt, now),
    ];
    if (input.after !== undefined) {
      const [cursor] = await tx
        .select({ id: task.id })
        .from(task)
        .where(and(eq(task.id, input.after), ...conditions))
        .limit(1);
      if (!cursor) return { status: "invalid_cursor" };
      conditions.push(
        sql`(${task.claimedAt}, ${task.id}) > (select claimed_at, id from task where id = ${cursor.id})`,
      );
    }
    const rows = await tx
      .select()
      .from(task)
      .where(and(...conditions))
      .orderBy(asc(task.claimedAt), asc(task.id))
      .limit(limit + 1);
    const items = rows.slice(0, limit);
    return { status: "ok", items, next: rows.length > limit ? (items.at(-1)?.id ?? null) : null };
  });
}
