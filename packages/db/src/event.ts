import type { Transaction } from "./coordination.ts";
import type { Actor } from "./principal.ts";
import type { PlanStatus, SessionStatus, TaskStatus } from "./schema/coordination.ts";
import { type Event, event } from "./schema/event.ts";

export type CoverageLostReason =
  | "omitted_paths"
  | "unrepresentable_paths"
  | "touched_capacity"
  | "collection_superseded";

export type SessionUpdateField =
  | "agent"
  | "intent"
  | "hostname"
  | "gitBranch"
  | "gitCommit"
  | "checkpoint"
  | "activityCount"
  | "status";

type AdrFileStatus = "proposed" | "accepted" | "deprecated" | "superseded";

export type AdrSyncChange =
  | { number: number; change: "added" | "restored"; statusFrom: null; statusTo: AdrFileStatus }
  | { number: number; change: "updated"; statusFrom: AdrFileStatus; statusTo: AdrFileStatus }
  | { number: number; change: "removed"; statusFrom: AdrFileStatus; statusTo: null };

export const MAX_ADR_SYNC_EVENT_CHANGES = 100;

export type ScratchpadUpdateField = "title" | "purpose" | "body" | "links";

export interface EventPayloads {
  "plan.created": { key: string; title: string; status: PlanStatus };
  "plan.updated": { title: string | null; bodyChanged: boolean };
  "plan.status_changed": { from: PlanStatus; to: Exclude<PlanStatus, "draft"> };
  "plan.log_appended": { message: string };
  "plan.decision_recorded": { text: string };
  "task.added": { title: string; position: number };
  "task.claimed": { stolenFromSessionId: string | null; leaseExpiresAt: string };
  "task.released": {
    reason:
      | "released"
      | "stolen"
      | "lease_expired"
      | "session_ended"
      | "session_stale"
      | "session_abandoned"
      | "plan_abandoned";
  };
  "task.started": { from: TaskStatus };
  "task.blocked": { from: TaskStatus; reason: string };
  "task.done": { from: TaskStatus };
  "session.started": { agent: string; intent: string };
  "session.updated": { fields: SessionUpdateField[] };
  "session.attached": { previousPlanId: string | null; previousTaskId: string | null };
  "session.heartbeat": {
    from: SessionStatus;
    to: "active" | "idle";
    renewedClaimCount: number;
    releasedClaimCount: number;
    collectionId: string;
  };
  "session.status_changed": { from: SessionStatus; to: "stale" | "abandoned" };
  "session.ended": { from: SessionStatus; summary: string };
  "scope.added": { scopeId: string; pattern: string };
  "scope.removed": { scopeId: string; pattern: string };
  "scope.touched": { collectionId: string; paths: string[] };
  "scope.collection_finalized": { collectionId: string; pathCount: number };
  "scope.coverage_lost": {
    collectionId: string | null;
    reason: CoverageLostReason;
    pathCount: number | null;
  };
  "adr.reserved": { adrId: string; number: number; title: string; slug: string; floor: number };
  "adr.synced": {
    commitSha: string;
    previousCommitSha: string | null;
    forced: boolean;
    added: number;
    updated: number;
    removed: number;
    changes: AdrSyncChange[];
    truncated: boolean;
  };
  "backlog.pickup": {
    revision: number;
    recovery: { sessionId: string; at: string } | null;
    noWork: { reason: string; nextCheck: string } | null;
  };
  "backlog.changed": { revision: number; op: string; key: string; stepKey: string | null };
  "scratchpad.created": {
    scratchpadId: string;
    key: string;
    title: string;
    pinnedPosition: number | null;
  };
  "scratchpad.updated": {
    scratchpadId: string;
    key: string;
    revision: number;
    fields: ScratchpadUpdateField[];
  };
  "scratchpad.pin_changed": {
    scratchpadId: string;
    key: string;
    from: number | null;
    to: number | null;
  };
  "scratchpad.archived": { scratchpadId: string; key: string; revision: number };
  "scratchpad.note_appended": { scratchpadId: string; key: string; noteId: string };
}

export type EventType = keyof EventPayloads;

export const EVENT_PAYLOAD_VERSIONS: { readonly [T in EventType]: number } = {
  "plan.created": 1,
  "plan.updated": 1,
  "plan.status_changed": 1,
  "plan.log_appended": 1,
  "plan.decision_recorded": 1,
  "task.added": 1,
  "task.claimed": 1,
  "task.released": 1,
  "task.started": 1,
  "task.blocked": 1,
  "task.done": 1,
  "session.started": 1,
  "session.updated": 1,
  "session.attached": 1,
  "session.heartbeat": 1,
  "session.status_changed": 1,
  "session.ended": 1,
  "scope.added": 1,
  "scope.removed": 1,
  "scope.touched": 1,
  "scope.collection_finalized": 1,
  "scope.coverage_lost": 1,
  "adr.reserved": 1,
  "adr.synced": 1,
  "backlog.pickup": 1,
  "backlog.changed": 1,
  "scratchpad.created": 1,
  "scratchpad.updated": 1,
  "scratchpad.pin_changed": 1,
  "scratchpad.archived": 1,
  "scratchpad.note_appended": 1,
};

export const MAX_EVENT_DTO_BYTES = 64 * 1024;

export const MAX_EVENT_PAYLOAD_BYTES = 60 * 1024;

export function encodedJsonBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value) ?? "", "utf8");
}

export class EventPayloadTooLargeError extends Error {
  constructor(type: string, bytes: number) {
    super(`${type} payload is ${bytes} bytes; the limit is ${MAX_EVENT_PAYLOAD_BYTES}.`);
    this.name = "EventPayloadTooLargeError";
  }
}

export interface EventInput<T extends EventType> {
  projectId: string;
  type: T;
  payload: EventPayloads[T];
  actor: Actor;
  planId?: string | null;
  taskId?: string | null;
  sessionId?: string | null;
  now: Date;
  effectiveAt?: Date;
  id?: string;
  creationFingerprint?: string | null;
}

export async function insertEvent<T extends EventType>(
  tx: Transaction,
  input: EventInput<T>,
): Promise<Event> {
  const bytes = encodedJsonBytes(input.payload);
  if (bytes > MAX_EVENT_PAYLOAD_BYTES) throw new EventPayloadTooLargeError(input.type, bytes);

  const actor = input.actor;
  const [row] = await tx
    .insert(event)
    .values({
      id: input.id,
      projectId: input.projectId,
      type: input.type,
      payloadVersion: EVENT_PAYLOAD_VERSIONS[input.type],
      payload: input.payload,
      actorKind: actor.kind,
      actorUserId: actor.kind === "user" ? actor.userId : null,
      actorKeyId: actor.kind === "project_key" ? actor.keyId : null,
      actorSessionId: actor.kind === "system" ? null : (actor.sessionId ?? null),
      planId: input.planId ?? null,
      taskId: input.taskId ?? null,
      sessionId: input.sessionId ?? null,
      effectiveAt: input.effectiveAt ?? input.now,
      creationFingerprint: input.creationFingerprint ?? null,
      createdAt: input.now,
    })
    .returning();
  if (!row) throw new Error("event insert returned no row");
  return row;
}
