import { and, eq, gt, inArray, ne, type SQL, sql } from "drizzle-orm";
import { stepConflict } from "./backlog-read.ts";
import { type CoordinationContext, withAuthorizedCoordinationLock } from "./coordination.ts";
import { insertEvent } from "./event.ts";
import type { Db } from "./index.ts";
import {
  abandonedAt,
  type Conflict,
  claimableCondition,
  claimConflictMessage,
  claimedBy,
  conflict,
  type Forbidden,
  loadOwnedSession,
  type NotFound,
  notFound,
  notLiveSessionConflict,
  releaseClaims,
  type SessionState,
  sessionState,
  staleAt,
} from "./lifecycle.ts";
import { CLAIM_LEASE_MS, isClaimUsable } from "./liveness.ts";
import { loadTaskView, type TaskView } from "./plan.ts";
import type { Principal } from "./principal.ts";
import {
  type AgentSession,
  agentSession,
  type PlanStatus,
  plan,
  type Task,
  task,
} from "./schema/coordination.ts";

export interface TaskActionInput {
  projectId: string;
  taskId: string;
  sessionId: string;
  principal: Principal;
}

export type ClaimConflict = Conflict & { holder?: { sessionId: string; intent: string } };

export type TaskActionOutcome<T = object> =
  | ({ status: "ok"; task: Task; changed: boolean } & T)
  | NotFound
  | Forbidden
  | ClaimConflict;

export type TaskActionResult<T = object> =
  | ({ status: "ok"; task: Task; view: TaskView; changed: boolean } & T)
  | NotFound
  | Forbidden
  | ClaimConflict;

async function taskAction<T extends object>(
  db: Db,
  input: { projectId: string; principal: Principal },
  fn: (context: CoordinationContext) => Promise<TaskActionOutcome<T>>,
): Promise<TaskActionResult<T>> {
  return withAuthorizedCoordinationLock(db, input, async (context) => {
    const outcome = await fn(context);
    if (outcome.status !== "ok") return outcome;
    return { ...outcome, view: await loadTaskView(context.tx, outcome.task.id, context.now) };
  });
}

interface LoadedAction {
  session: SessionState;
  task: Task;
  planStatus: PlanStatus;
  holder: AgentSession | null;
}

async function loadAction(
  { tx, now }: CoordinationContext,
  input: TaskActionInput,
): Promise<NotFound | Forbidden | ({ status: "ok" } & LoadedAction)> {
  const loaded = await loadOwnedSession(tx, input.projectId, input.sessionId, input.principal, now);
  if (loaded.status !== "ok") return loaded;
  const [found] = await tx
    .select({ task, planStatus: plan.status })
    .from(task)
    .innerJoin(plan, and(eq(plan.id, task.planId), eq(plan.projectId, task.projectId)))
    .where(and(eq(task.id, input.taskId), eq(task.projectId, input.projectId)))
    .limit(1);
  if (!found) return notFound;
  let holder: AgentSession | null = null;
  if (found.task.claimedBySessionId !== null) {
    if (found.task.claimedBySessionId === loaded.session.id) {
      holder = loaded.session;
    } else {
      const [row] = await tx
        .select()
        .from(agentSession)
        .where(eq(agentSession.id, found.task.claimedBySessionId))
        .limit(1);
      holder = row ?? null;
    }
  }
  return {
    status: "ok",
    session: loaded.session,
    task: found.task,
    planStatus: found.planStatus,
    holder,
  };
}

function notHolderConflict(loaded: LoadedAction, now: Date): ClaimConflict {
  const { holder, task: row, session } = loaded;
  if (holder && holder.id !== session.id && isClaimUsable(row, holder, now)) {
    const conflictHolder = { sessionId: holder.id, intent: holder.intent };
    return { ...conflict(claimConflictMessage(conflictHolder)), holder: conflictHolder };
  }
  return conflict(
    `Session ${session.id} does not hold a current claim on this Task. Claim it first.`,
  );
}

function heldBy(sessionId: string, now: Date): SQL {
  return and(claimedBy(sessionId), gt(task.leaseExpiresAt, now)) as SQL;
}

export async function claimTask(
  db: Db,
  input: TaskActionInput & { steal?: boolean },
): Promise<TaskActionResult<{ stolenFromSessionId: string | null }>> {
  return taskAction<{ stolenFromSessionId: string | null }>(db, input, (context) =>
    claimTaskLocked(context, input),
  );
}

export async function claimTaskLocked(
  context: CoordinationContext,
  input: TaskActionInput & { steal?: boolean },
): Promise<TaskActionOutcome<{ stolenFromSessionId: string | null }>> {
  const { tx, now } = context;
  const loaded = await loadAction(context, input);
  if (loaded.status !== "ok") return loaded;
  const { session, task: before, holder } = loaded;
  const notLive = notLiveSessionConflict(session);
  if (notLive) return notLive;
  if (loaded.planStatus !== "active") {
    return conflict(
      `The Plan is ${loaded.planStatus}; Tasks can be claimed only in an active Plan.`,
    );
  }
  if (before.status === "done") return conflict("The Task is done.");
  if (holder?.id === session.id && isClaimUsable(before, holder, now)) {
    return { status: "ok", task: before, changed: false, stolenFromSessionId: null };
  }

  const waiting = await stepConflict(tx, input.projectId, before, false);
  if (waiting) return conflict(waiting);
  const eligible = input.steal ? sql`true` : claimableCondition(now);
  const leaseExpiresAt = new Date(now.getTime() + CLAIM_LEASE_MS);
  const [claimed] = await tx
    .update(task)
    .set({ claimedBySessionId: session.id, claimedAt: now, leaseExpiresAt, updatedAt: now })
    .where(
      and(
        eq(task.id, before.id),
        eq(task.projectId, input.projectId),
        ne(task.status, "done"),
        sql`exists (select 1 from ${plan} where ${plan.id} = ${task.planId} and ${plan.status} = 'active')`,
        eligible,
      ),
    )
    .returning();
  if (!claimed) return notHolderConflict(loaded, now);

  let stolenFromSessionId: string | null = null;
  const actor = { ...input.principal, sessionId: session.id };
  if (holder && before.leaseExpiresAt) {
    if (holder.id !== session.id && isClaimUsable(before, holder, now)) {
      stolenFromSessionId = holder.id;
      await insertEvent(tx, {
        projectId: input.projectId,
        type: "task.released",
        payload: { reason: "stolen" },
        actor,
        planId: before.planId,
        taskId: before.id,
        sessionId: holder.id,
        now,
      });
    } else {
      const holderState = sessionState(holder, now);
      const leaseLapsed = before.leaseExpiresAt.getTime() <= now.getTime();
      const reason = leaseLapsed
        ? "lease_expired"
        : holderState.effectiveStatus === "stale"
          ? "session_stale"
          : "session_abandoned";
      await insertEvent(tx, {
        projectId: input.projectId,
        type: "task.released",
        payload: { reason },
        actor: { kind: "system" },
        planId: before.planId,
        taskId: before.id,
        sessionId: holder.id,
        now,
        effectiveAt: leaseLapsed
          ? before.leaseExpiresAt
          : reason === "session_stale"
            ? staleAt(holder)
            : abandonedAt(holder),
      });
    }
  }
  await insertEvent(tx, {
    projectId: input.projectId,
    type: "task.claimed",
    payload: { stolenFromSessionId, leaseExpiresAt: leaseExpiresAt.toISOString() },
    actor,
    planId: claimed.planId,
    taskId: claimed.id,
    sessionId: session.id,
    now,
  });
  return { status: "ok", task: claimed, changed: true, stolenFromSessionId };
}

export async function releaseTask(db: Db, input: TaskActionInput): Promise<TaskActionResult> {
  return taskAction<object>(db, input, async (context) => {
    const { tx, now } = context;
    const loaded = await loadAction(context, input);
    if (loaded.status !== "ok") return loaded;
    const { session, task: before, holder } = loaded;
    if (!holder) return { status: "ok", task: before, changed: false };
    if (holder.id !== session.id) {
      return isClaimUsable(before, holder, now)
        ? notHolderConflict(loaded, now)
        : { status: "ok", task: before, changed: false };
    }
    const notLive = notLiveSessionConflict(session);
    if (notLive) return notLive;

    await releaseClaims(tx, {
      projectId: input.projectId,
      now,
      where: and(eq(task.id, before.id), claimedBy(session.id)) as SQL,
      reason: "released",
      actor: { ...input.principal, sessionId: session.id },
    });
    const [after] = await tx.select().from(task).where(eq(task.id, before.id));
    if (!after) throw new Error("task disappeared under the coordination lock");
    return { status: "ok", task: after, changed: true };
  });
}

export async function startTask(db: Db, input: TaskActionInput): Promise<TaskActionResult> {
  return taskAction<object>(db, input, (context) => startTaskLocked(context, input));
}

export async function startTaskLocked(
  context: CoordinationContext,
  input: TaskActionInput,
): Promise<TaskActionOutcome<object>> {
  const { tx, now } = context;
  const loaded = await loadAction(context, input);
  if (loaded.status !== "ok") return loaded;
  const { session, task: before } = loaded;
  const notLive = notLiveSessionConflict(session);
  if (notLive) return notLive;
  if (loaded.planStatus !== "active") {
    return conflict(
      `The Plan is ${loaded.planStatus}; Tasks can be started only in an active Plan.`,
    );
  }
  if (before.status === "done") return conflict("The Task is done.");
  const holds = loaded.holder?.id === session.id && isClaimUsable(before, loaded.holder, now);
  if (holds && before.status === "in_progress") {
    return { status: "ok", task: before, changed: false };
  }

  const waiting = await stepConflict(tx, input.projectId, before, false);
  if (waiting) return conflict(waiting);
  const [started] = await tx
    .update(task)
    .set({ status: "in_progress", blockReason: null, blockedAt: null, updatedAt: now })
    .where(
      and(
        eq(task.id, before.id),
        heldBy(session.id, now),
        inArray(task.status, ["todo", "blocked"]),
      ),
    )
    .returning();
  if (started) {
    await insertEvent(tx, {
      projectId: input.projectId,
      type: "task.started",
      payload: { from: before.status },
      actor: { ...input.principal, sessionId: session.id },
      planId: started.planId,
      taskId: started.id,
      sessionId: session.id,
      now,
    });
    return { status: "ok", task: started, changed: true };
  }
  return notHolderConflict(loaded, now);
}

export async function blockTask(
  db: Db,
  input: TaskActionInput & { reason: string },
): Promise<TaskActionResult> {
  return taskAction<object>(db, input, async (context) => {
    const { tx, now } = context;
    const loaded = await loadAction(context, input);
    if (loaded.status !== "ok") return loaded;
    const { session, task: before } = loaded;
    const notLive = notLiveSessionConflict(session);
    if (notLive) return notLive;
    const closed = closedPlanConflict(loaded.planStatus);
    if (closed) return closed;
    if (before.status === "done") return conflict("The Task is done.");
    const holds = loaded.holder?.id === session.id && isClaimUsable(before, loaded.holder, now);
    if (holds && before.status === "blocked" && before.blockReason === input.reason) {
      return { status: "ok", task: before, changed: false };
    }

    const [blocked] = await tx
      .update(task)
      .set({
        status: "blocked",
        blockReason: input.reason,
        blockedAt: before.status === "blocked" ? before.blockedAt : now,
        updatedAt: now,
      })
      .where(and(eq(task.id, before.id), heldBy(session.id, now), ne(task.status, "done")))
      .returning();
    if (!blocked) return notHolderConflict(loaded, now);
    await insertEvent(tx, {
      projectId: input.projectId,
      type: "task.blocked",
      payload: { from: before.status, reason: input.reason },
      actor: { ...input.principal, sessionId: session.id },
      planId: blocked.planId,
      taskId: blocked.id,
      sessionId: session.id,
      now,
    });
    return { status: "ok", task: blocked, changed: true };
  });
}

export async function doneTask(db: Db, input: TaskActionInput): Promise<TaskActionResult> {
  return taskAction<object>(db, input, async (context) => {
    const { tx, now } = context;
    const loaded = await loadAction(context, input);
    if (loaded.status !== "ok") return loaded;
    const { session, task: before } = loaded;
    const notLive = notLiveSessionConflict(session);
    if (notLive) return notLive;
    if (before.status === "done") return { status: "ok", task: before, changed: false };
    const closed = closedPlanConflict(loaded.planStatus);
    if (closed) return closed;

    const waiting = await stepConflict(tx, input.projectId, before, true);
    if (waiting) return conflict(waiting);
    const [done] = await tx
      .update(task)
      .set({
        status: "done",
        blockReason: null,
        blockedAt: null,
        claimedBySessionId: null,
        claimedAt: null,
        leaseExpiresAt: null,
        updatedAt: now,
      })
      .where(and(eq(task.id, before.id), heldBy(session.id, now)))
      .returning();
    if (!done) return notHolderConflict(loaded, now);
    await insertEvent(tx, {
      projectId: input.projectId,
      type: "task.done",
      payload: { from: before.status },
      actor: { ...input.principal, sessionId: session.id },
      planId: done.planId,
      taskId: done.id,
      sessionId: session.id,
      now,
    });
    return { status: "ok", task: done, changed: true };
  });
}

function closedPlanConflict(status: PlanStatus): Conflict | undefined {
  if (status === "active" || status === "paused") return undefined;
  return conflict(`The Plan is ${status}; its Tasks cannot change.`);
}
