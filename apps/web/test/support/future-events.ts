import { randomUUID } from "node:crypto";
import { type Db, type Event as EventRow, schema } from "@hivemind/db";

export function canary(): string {
  return `hm-canary-${randomUUID()}`;
}

export function futureShapes(secret: string) {
  return {
    "unknown type": { type: "plan.archived", payloadVersion: 1, payload: { secret } },
    "newer reason": { type: "task.released", payloadVersion: 1, payload: { reason: secret } },
    "unsupported version": {
      type: "plan.log_appended",
      payloadVersion: 2,
      payload: { message: secret },
    },
    "extra field": {
      type: "task.done",
      payloadVersion: 1,
      payload: { from: "in_progress", secret },
    },
  } as const;
}

export type FutureEventInput = Pick<EventRow, "projectId" | "type" | "payloadVersion"> & {
  payload: unknown;
} & Partial<
    Pick<
      EventRow,
      | "id"
      | "actorKind"
      | "actorUserId"
      | "actorKeyId"
      | "actorSessionId"
      | "planId"
      | "taskId"
      | "sessionId"
      | "creationFingerprint"
      | "effectiveAt"
      | "createdAt"
    >
  >;

export async function insertFutureEvent(db: Db, input: FutureEventInput): Promise<EventRow> {
  const now = new Date();
  const [row] = await db
    .insert(schema.event)
    .values({
      actorKind: "system",
      effectiveAt: now,
      createdAt: now,
      ...input,
    })
    .returning();
  if (!row) throw new Error("event insert returned no row");
  return row;
}
