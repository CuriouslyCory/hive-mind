import { z } from "zod";
import {
  ADR_SLUG_PATTERN,
  ADR_STATUSES,
  MAX_ADR_NUMBER,
  MAX_ADR_SLUG_LENGTH,
  MAX_ADR_TITLE_LENGTH,
  MIN_ADR_NUMBER,
} from "./adr.ts";
import { actorSchema } from "./auth.ts";
import { backlogKeySchema, noWorkSchema } from "./backlog.ts";
import {
  countSchema,
  decimalStringSchema,
  idSchema,
  markdownSchema,
  pageSchema,
  paginationInputShape,
  textSchema,
  timestampSchema,
} from "./common.ts";
import {
  actorSessionInputShape,
  decisionTextSchema,
  planKeySchema,
  planRefSchema,
  planStatusSchema,
  planTitleSchema,
  targetPlanStatusSchema,
} from "./plan.ts";
import { MAX_COLLECTION_BATCH_PATHS, scopeValueSchema } from "./scope.ts";
import {
  MAX_PINNED_SCRATCHPADS,
  scratchpadKeySchema,
  scratchpadRevisionSchema,
  scratchpadTitleSchema,
} from "./scratchpad.ts";
import {
  agentNameSchema,
  gitCommitSchema,
  sessionIntentSchema,
  sessionStatusSchema,
} from "./session.ts";
import { blockReasonSchema, taskStatusSchema, taskTitleSchema } from "./task.ts";

export const MAX_EVENT_BYTES = 64 * 1024;

export const EVENT_PAYLOAD_VERSION = 1;

export const CLAIM_RELEASE_REASONS = [
  "released",
  "stolen",
  "lease_expired",
  "session_stale",
  "session_ended",
  "session_abandoned",
  "plan_abandoned",
] as const;

export const claimReleaseReasonSchema = z.enum(CLAIM_RELEASE_REASONS);

export const COVERAGE_LOST_REASONS = [
  "omitted_paths",
  "unrepresentable_paths",
  "touched_capacity",
  "collection_superseded",
] as const;

export const coverageLostReasonSchema = z.enum(COVERAGE_LOST_REASONS);

export const SESSION_UPDATE_FIELDS = [
  "agent",
  "intent",
  "hostname",
  "gitBranch",
  "gitCommit",
  "checkpoint",
  "activityCount",
  "status",
] as const;

export const SCRATCHPAD_UPDATE_FIELDS = ["title", "purpose", "body", "links"] as const;

const pinnedPositionSchema = z.int().min(1).max(MAX_PINNED_SCRATCHPADS).nullable();

export const ADR_SYNC_CHANGE_KINDS = ["added", "restored", "updated", "removed"] as const;

export const MAX_ADR_SYNC_EVENT_CHANGES = 100;

const adrNumberSchema = z.int().min(MIN_ADR_NUMBER).max(MAX_ADR_NUMBER);
const adrStatusSchema = z.enum(ADR_STATUSES);
const adrTitleSchema = textSchema(MAX_ADR_TITLE_LENGTH);
const adrSlugSchema = z
  .string()
  .max(MAX_ADR_SLUG_LENGTH)
  .regex(ADR_SLUG_PATTERN, "Must be lowercase words joined by hyphens.");

const adrSyncChangeKindSchema = z.enum(ADR_SYNC_CHANGE_KINDS);

const adrSyncChangeSchema = z.discriminatedUnion("change", [
  z.strictObject({
    number: adrNumberSchema,
    change: adrSyncChangeKindSchema.extract(["added", "restored"]),
    statusFrom: z.null(),
    statusTo: adrStatusSchema,
  }),
  z.strictObject({
    number: adrNumberSchema,
    change: adrSyncChangeKindSchema.extract(["updated"]),
    statusFrom: adrStatusSchema,
    statusTo: adrStatusSchema,
  }),
  z.strictObject({
    number: adrNumberSchema,
    change: adrSyncChangeKindSchema.extract(["removed"]),
    statusFrom: adrStatusSchema,
    statusTo: z.null(),
  }),
]);

const eventPayloads = {
  "plan.created": z.strictObject({
    key: planKeySchema,
    title: planTitleSchema,
    status: planStatusSchema,
  }),
  "plan.updated": z.strictObject({
    title: planTitleSchema.nullable(),
    bodyChanged: z.boolean(),
  }),
  "plan.status_changed": z.strictObject({
    from: planStatusSchema,
    to: targetPlanStatusSchema,
  }),
  "plan.log_appended": z.strictObject({
    message: markdownSchema(),
  }),
  "plan.decision_recorded": z.strictObject({
    text: decisionTextSchema,
  }),
  "task.added": z.strictObject({
    title: taskTitleSchema,
    position: countSchema,
  }),
  "task.claimed": z.strictObject({
    stolenFromSessionId: idSchema.nullable(),
    leaseExpiresAt: timestampSchema,
  }),
  "task.released": z.strictObject({
    reason: claimReleaseReasonSchema,
  }),
  "task.started": z.strictObject({
    from: taskStatusSchema,
  }),
  "task.blocked": z.strictObject({
    from: taskStatusSchema,
    reason: blockReasonSchema,
  }),
  "task.done": z.strictObject({
    from: taskStatusSchema,
  }),
  "session.started": z.strictObject({
    agent: agentNameSchema,
    intent: sessionIntentSchema,
  }),
  "session.updated": z.strictObject({
    fields: z.array(z.enum(SESSION_UPDATE_FIELDS)).min(1).max(SESSION_UPDATE_FIELDS.length),
  }),
  "session.attached": z.strictObject({
    previousPlanId: idSchema.nullable(),
    previousTaskId: idSchema.nullable(),
  }),
  "session.heartbeat": z.strictObject({
    from: sessionStatusSchema,
    to: z.enum(["active", "idle"]),
    renewedClaimCount: countSchema,
    releasedClaimCount: countSchema,
    collectionId: idSchema,
  }),
  "session.status_changed": z.strictObject({
    from: sessionStatusSchema,
    to: z.enum(["stale", "abandoned"]),
  }),
  "session.ended": z.strictObject({
    from: sessionStatusSchema,
    summary: markdownSchema(),
  }),
  "scope.added": z.strictObject({
    scopeId: idSchema,
    pattern: scopeValueSchema,
  }),
  "scope.removed": z.strictObject({
    scopeId: idSchema,
    pattern: scopeValueSchema,
  }),
  "scope.touched": z.strictObject({
    collectionId: idSchema,
    paths: z.array(scopeValueSchema).min(1).max(MAX_COLLECTION_BATCH_PATHS),
  }),
  "scope.collection_finalized": z.strictObject({
    collectionId: idSchema,
    pathCount: countSchema,
  }),
  "scope.coverage_lost": z.strictObject({
    collectionId: idSchema.nullable(),
    reason: coverageLostReasonSchema,
    pathCount: countSchema.nullable(),
  }),
  "adr.reserved": z.strictObject({
    adrId: idSchema,
    number: adrNumberSchema,
    title: adrTitleSchema,
    slug: adrSlugSchema,
    floor: z.int().min(0).max(MAX_ADR_NUMBER),
  }),
  "adr.synced": z.strictObject({
    commitSha: gitCommitSchema,
    previousCommitSha: gitCommitSchema.nullable(),
    forced: z.boolean(),
    added: countSchema,
    updated: countSchema,
    removed: countSchema,
    changes: z.array(adrSyncChangeSchema).max(MAX_ADR_SYNC_EVENT_CHANGES),
    truncated: z.boolean(),
  }),
  "backlog.pickup": z.strictObject({
    revision: z.int().min(0).max(2147483647),
    recovery: z.strictObject({ sessionId: idSchema, at: timestampSchema }).nullable(),
    noWork: noWorkSchema.nullable(),
  }),
  "backlog.changed": z.strictObject({
    revision: scratchpadRevisionSchema,
    op: textSchema(32),
    key: backlogKeySchema,
    stepKey: backlogKeySchema.nullable(),
  }),
  "scratchpad.created": z.strictObject({
    scratchpadId: idSchema,
    key: scratchpadKeySchema,
    title: scratchpadTitleSchema,
    pinnedPosition: pinnedPositionSchema,
  }),
  "scratchpad.updated": z.strictObject({
    scratchpadId: idSchema,
    key: scratchpadKeySchema,
    revision: scratchpadRevisionSchema,
    fields: z.array(z.enum(SCRATCHPAD_UPDATE_FIELDS)).min(1).max(SCRATCHPAD_UPDATE_FIELDS.length),
  }),
  "scratchpad.pin_changed": z.strictObject({
    scratchpadId: idSchema,
    key: scratchpadKeySchema,
    from: pinnedPositionSchema,
    to: pinnedPositionSchema,
  }),
  "scratchpad.archived": z.strictObject({
    scratchpadId: idSchema,
    key: scratchpadKeySchema,
    revision: scratchpadRevisionSchema,
  }),
  "scratchpad.note_appended": z.strictObject({
    scratchpadId: idSchema,
    key: scratchpadKeySchema,
    noteId: idSchema,
  }),
} as const;

export type EventType = keyof typeof eventPayloads;

export const EVENT_TYPES = Object.keys(eventPayloads) as EventType[];

const eventBaseShape = {
  id: idSchema,
  projectId: idSchema,
  seq: decimalStringSchema,
  writerXid: decimalStringSchema,
  actor: actorSchema,
  actorSessionId: idSchema.nullable(),
  planId: idSchema.nullable(),
  taskId: idSchema.nullable(),
  sessionId: idSchema.nullable(),
  effectiveAt: timestampSchema,
  createdAt: timestampSchema,
};

function eventVariant<T extends EventType>(type: T) {
  return z.strictObject({
    ...eventBaseShape,
    payloadVersion: z.literal(EVENT_PAYLOAD_VERSION),
    type: z.literal(type),
    payload: eventPayloads[type],
  });
}

export const knownEventSchema = z.discriminatedUnion("type", [
  eventVariant("plan.created"),
  eventVariant("plan.updated"),
  eventVariant("plan.status_changed"),
  eventVariant("plan.log_appended"),
  eventVariant("plan.decision_recorded"),
  eventVariant("task.added"),
  eventVariant("task.claimed"),
  eventVariant("task.released"),
  eventVariant("task.started"),
  eventVariant("task.blocked"),
  eventVariant("task.done"),
  eventVariant("session.started"),
  eventVariant("session.updated"),
  eventVariant("session.attached"),
  eventVariant("session.heartbeat"),
  eventVariant("session.status_changed"),
  eventVariant("session.ended"),
  eventVariant("scope.added"),
  eventVariant("scope.removed"),
  eventVariant("scope.touched"),
  eventVariant("scope.collection_finalized"),
  eventVariant("scope.coverage_lost"),
  eventVariant("adr.reserved"),
  eventVariant("adr.synced"),
  eventVariant("backlog.changed"),
  eventVariant("backlog.pickup"),
  eventVariant("scratchpad.created"),
  eventVariant("scratchpad.updated"),
  eventVariant("scratchpad.pin_changed"),
  eventVariant("scratchpad.archived"),
  eventVariant("scratchpad.note_appended"),
]);

export type KnownEvent = z.infer<typeof knownEventSchema>;

export const eventMetadataSchema = z.strictObject(eventBaseShape);

export type EventMetadata = z.infer<typeof eventMetadataSchema>;

export const UNAVAILABLE_EVENT_TYPE = "event.unavailable";

export const unavailableEventSchema = z.strictObject({
  ...eventBaseShape,
  type: z.literal(UNAVAILABLE_EVENT_TYPE),
  payloadVersion: z.literal(1),
  payload: z.strictObject({}),
});

export type UnavailableEvent = z.infer<typeof unavailableEventSchema>;

export const eventSchema = z.discriminatedUnion("type", [
  ...knownEventSchema.options,
  unavailableEventSchema,
]);

export type Event = z.infer<typeof eventSchema>;

export type EventPayload<T extends EventType> = z.infer<(typeof eventPayloads)[T]>;

export const eventPageSchema = pageSchema(eventSchema);

export type EventPage = z.infer<typeof eventPageSchema>;

export const listProjectEventsInputSchema = z.strictObject({
  id: idSchema,
  ...paginationInputShape,
});

export type ListProjectEventsInput = z.input<typeof listProjectEventsInputSchema>;

export const listPlanLogInputSchema = z.strictObject({
  id: idSchema,
  planRef: planRefSchema,
  ...paginationInputShape,
});

export type ListPlanLogInput = z.input<typeof listPlanLogInputSchema>;

export const listSessionEventsInputSchema = z.strictObject({
  id: idSchema,
  sessionId: idSchema,
  ...paginationInputShape,
});

export type ListSessionEventsInput = z.input<typeof listSessionEventsInputSchema>;

export const appendPlanLogInputSchema = z.strictObject({
  id: idSchema,
  planRef: planRefSchema,
  eventId: idSchema,
  message: markdownSchema(),
  ...actorSessionInputShape,
});

export type AppendPlanLogInput = z.input<typeof appendPlanLogInputSchema>;

export const appendPlanLogOutputSchema = z.strictObject({
  event: eventSchema,
  created: z.boolean(),
});

export type AppendPlanLogOutput = z.infer<typeof appendPlanLogOutputSchema>;

export const recordPlanDecisionInputSchema = z.strictObject({
  id: idSchema,
  planRef: planRefSchema,
  eventId: idSchema,
  text: decisionTextSchema,
  ...actorSessionInputShape,
});

export type RecordPlanDecisionInput = z.input<typeof recordPlanDecisionInputSchema>;

export const recordPlanDecisionOutputSchema = z.strictObject({
  event: eventSchema,
  created: z.boolean(),
});

export type RecordPlanDecisionOutput = z.infer<typeof recordPlanDecisionOutputSchema>;
