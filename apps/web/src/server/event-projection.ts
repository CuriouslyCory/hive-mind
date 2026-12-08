import {
  type Actor,
  type Event,
  eventMetadataSchema,
  idSchema,
  type KnownEvent,
  knownEventSchema,
  MAX_EVENT_BYTES,
  UNAVAILABLE_EVENT_TYPE,
} from "@hivemind/contract";
import { type Event as EventRow, encodedJsonBytes, MAX_EVENT_PAYLOAD_BYTES } from "@hivemind/db";

export type EventProjectionFailure =
  | "invalid_metadata"
  | "invalid_payload_version"
  | "payload_too_large"
  | "event_too_large";

export class EventProjectionError extends Error {
  readonly code: EventProjectionFailure;

  constructor(code: EventProjectionFailure, eventId: string | null) {
    super(`Event ${eventId ?? "with an invalid id"} cannot be read: ${code}.`);
    this.name = "EventProjectionError";
    this.code = code;
  }
}

export interface KnownEventDecoder {
  safeParse(value: unknown): { success: true; data: KnownEvent } | { success: false };
}

export function createEventProjector(known: KnownEventDecoder): (row: EventRow) => Event {
  return (row) => {
    const safeId = idSchema.safeParse(row.id).success ? row.id : null;
    const fail = (code: EventProjectionFailure) => new EventProjectionError(code, safeId);

    const metadata = eventMetadataSchema.safeParse({
      id: row.id,
      projectId: row.projectId,
      seq: row.seq,
      writerXid: row.writerXid,
      actor: actorOf(row),
      actorSessionId: row.actorSessionId,
      planId: row.planId,
      taskId: row.taskId,
      sessionId: row.sessionId,
      effectiveAt: isoTimestamp(row.effectiveAt),
      createdAt: isoTimestamp(row.createdAt),
    });
    if (!metadata.success) throw fail("invalid_metadata");
    if (!Number.isSafeInteger(row.payloadVersion) || row.payloadVersion < 1) {
      throw fail("invalid_payload_version");
    }
    if (encodedJsonBytes(row.payload) > MAX_EVENT_PAYLOAD_BYTES) throw fail("payload_too_large");

    const decoded = known.safeParse({
      ...metadata.data,
      type: row.type,
      payloadVersion: row.payloadVersion,
      payload: row.payload,
    });
    const projected: Event = decoded.success
      ? decoded.data
      : { ...metadata.data, type: UNAVAILABLE_EVENT_TYPE, payloadVersion: 1, payload: {} };

    if (encodedJsonBytes(projected) > MAX_EVENT_BYTES) throw fail("event_too_large");
    return projected;
  };
}

export const projectEvent = createEventProjector(knownEventSchema);

function actorOf(row: EventRow): Actor | undefined {
  if (row.actorKind === "system") return { kind: "system" };
  if (row.actorKind === "user" && row.actorUserId) return { kind: "user", userId: row.actorUserId };
  if (row.actorKind === "project_key" && row.actorKeyId) {
    return { kind: "project_key", keyId: row.actorKeyId };
  }
  return undefined;
}

function isoTimestamp(value: Date): string | undefined {
  return value instanceof Date && !Number.isNaN(value.getTime()) ? value.toISOString() : undefined;
}
