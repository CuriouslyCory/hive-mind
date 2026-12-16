import { and, desc, eq, inArray } from "drizzle-orm";
import type { CoordinationContext, Transaction } from "./coordination.ts";
import { githubWaiting, refreshStatus } from "./github.ts";
import { staleAt } from "./lifecycle.ts";
import { selectTaskViews, toTaskView } from "./plan.ts";
import {
  type Backlog,
  type BacklogEntry,
  type BacklogStep,
  backlogRevision,
} from "./schema/backlog.ts";
import { type Task, task } from "./schema/coordination.ts";
import { event } from "./schema/event.ts";

export async function revisionOf(tx: Transaction, projectId: string, revision?: number) {
  const [row] = await tx
    .select()
    .from(backlogRevision)
    .where(
      and(
        eq(backlogRevision.projectId, projectId),
        revision === undefined ? undefined : eq(backlogRevision.revision, revision),
      ),
    )
    .orderBy(desc(backlogRevision.revision))
    .limit(1);
  return row;
}

export function entriesOf(queue: Backlog) {
  return queue.phases.flatMap((phase) => phase.entries);
}

export function stepIndex(queue: Backlog) {
  const index = new Map<string, BacklogStep>();
  for (const entry of entriesOf(queue)) {
    for (const step of entry.steps) index.set(`${entry.key}/${step.key}`, step);
  }
  return index;
}

export function prerequisite(step: BacklogStep, done: Set<string>) {
  const pending = step.requires?.find((key) => !done.has(key));
  if (pending) return `Waiting for ${pending}`;
  if (step.gate && !step.resolution) return `${step.gate.kind}: ${step.gate.reason}`;
  return null;
}

export async function completedRequirements(
  tx: Transaction,
  projectId: string,
  steps: Map<string, BacklogStep>,
  step: BacklogStep,
) {
  const required = step.requires ?? [];
  const ids = required.map((key) => steps.get(key)?.taskId).filter((id) => id !== undefined);
  if (!ids.length) return new Set<string>();
  const done = await tx
    .select({ id: task.id })
    .from(task)
    .where(and(eq(task.projectId, projectId), inArray(task.id, ids), eq(task.status, "done")));
  return new Set(required.filter((key) => done.some((item) => item.id === steps.get(key)?.taskId)));
}

export async function stepConflict(
  tx: Transaction,
  projectId: string,
  current: Task,
  finishing: boolean,
) {
  const row = await revisionOf(tx, projectId);
  if (!row) return null;
  const steps = stepIndex(row.snapshot);
  const step = [...steps.values()].find((item) => item.taskId === current.id);
  if (!step) return null;
  const entry = entriesOf(row.snapshot).find((item) => item.steps.includes(step));
  const external = entry && !finishing && githubWaiting(entry);
  if (external) return external;
  const done = await completedRequirements(tx, projectId, steps, step);
  const waiting = prerequisite(step, done);
  if (waiting || !finishing) return waiting;
  if (current.status !== "in_progress") return "Start this backlog step before finishing it.";
  return step.evidence.length ? null : "Record evidence for this backlog step before finishing it.";
}

export async function readBacklog({ tx, now }: CoordinationContext, projectId: string) {
  const current = await revisionOf(tx, projectId);
  const queue: Backlog = current?.snapshot ?? { templates: [], phases: [] };
  const steps = stepIndex(queue);
  const ids = [...steps.values()].map((step) => step.taskId);
  const rows = ids.length
    ? await selectTaskViews(tx).where(and(eq(task.projectId, projectId), inArray(task.id, ids)))
    : [];
  const byId = new Map(rows.map((row) => [row.task.id, row]));
  const done = new Set(
    [...steps]
      .filter(([, step]) => byId.get(step.taskId)?.task.status === "done")
      .map(([key]) => key),
  );
  const releases = ids.length
    ? await tx
        .selectDistinctOn([event.taskId], {
          taskId: event.taskId,
          sessionId: event.sessionId,
          at: event.effectiveAt,
        })
        .from(event)
        .where(
          and(
            eq(event.projectId, projectId),
            eq(event.type, "task.released"),
            inArray(event.taskId, ids),
          ),
        )
        .orderBy(event.taskId, desc(event.seq))
    : [];
  const lastRelease = new Map(releases.map((row) => [row.taskId, row]));
  function live(step: BacklogStep, entry: BacklogEntry) {
    const row = byId.get(step.taskId);
    if (!row) throw new Error("Missing backlog Task");
    const { task, claim } = toTaskView(row, now);
    const release = lastRelease.get(step.taskId);
    const stale =
      row.holderLastHeartbeatAt && staleAt({ lastHeartbeatAt: row.holderLastHeartbeatAt });
    const recovery =
      task.status === "done" || claim
        ? null
        : task.claimedBySessionId && task.leaseExpiresAt
          ? {
              sessionId: task.claimedBySessionId,
              at: (stale && stale < task.leaseExpiresAt
                ? stale
                : task.leaseExpiresAt
              ).toISOString(),
            }
          : release?.sessionId
            ? { sessionId: release.sessionId, at: release.at.toISOString() }
            : null;
    const waiting =
      task.status === "done"
        ? null
        : row.planStatus !== "active"
          ? `Plan is ${row.planStatus}`
          : (githubWaiting(entry) ??
            prerequisite(step, done) ??
            (task.status === "blocked" ? "Task blocked" : claim ? "Claimed" : null));
    return {
      ...step,
      status: task.status,
      planStatus: row.planStatus,
      blockedReason:
        task.blockReason === null ? null : [...task.blockReason].slice(0, 256).join(""),
      claim: claim && {
        sessionId: claim.sessionId,
        claimedAt: claim.claimedAt.toISOString(),
        leaseExpiresAt: claim.leaseExpiresAt.toISOString(),
      },
      ready: task.status !== "done" && !waiting,
      waiting,
      recovery,
      createdAt: task.createdAt.toISOString(),
      updatedAt: task.updatedAt.toISOString(),
    };
  }
  const phases = queue.phases.map((phase) => ({
    ...phase,
    entries: phase.entries.map((entry) => ({
      ...entry,
      steps: entry.steps.map((step) => live(step, entry)),
    })),
  }));
  const sync = queue.github;
  const changed = new Set(sync?.changes.map((item) => item.key));
  const actionable = phases.flatMap((phase) =>
    phase.entries
      .filter((entry) => changed.has(entry.key) && entry.steps.some((step) => step.ready))
      .map((entry) => entry.key),
  );
  return {
    ...(sync && { github: sync, refresh: { ...refreshStatus(sync, now), actionable } }),
    kind: "issues_backlog" as const,
    available: true as const,
    asOf: now.toISOString(),
    revision: current?.revision ?? 0,
    templates: queue.templates,
    phases,
  };
}
export type BacklogView = Awaited<ReturnType<typeof readBacklog>>;
