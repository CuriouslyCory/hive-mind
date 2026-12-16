import { z } from "zod";
import {
  idSchema,
  markdownSchema,
  pageSchema,
  paginationInputShape,
  textSchema,
  timestampSchema,
} from "./common.ts";
import { planKeySchema, planRefSchema } from "./plan.ts";
import { claimedTaskIdsSchema } from "./task.ts";

export const MAX_AGENT_NAME_LENGTH = 120;
export const MAX_SESSION_INTENT_LENGTH = 2048;
export const MAX_HOSTNAME_LENGTH = 255;
export const MAX_GIT_BRANCH_LENGTH = 255;

export const HEARTBEAT_INTERVAL_SECONDS = 60;
export const SESSION_STALE_AFTER_SECONDS = 5 * 60;
export const SESSION_ABANDONED_AFTER_SECONDS = 30 * 60;
export const CLAIM_LEASE_SECONDS = 5 * 60;

export const SESSION_STATUSES = ["active", "idle", "stale", "ended", "abandoned"] as const;

export const sessionStatusSchema = z.enum(SESSION_STATUSES);

export type SessionStatus = z.infer<typeof sessionStatusSchema>;

export const liveSessionStatusSchema = z.enum(["active", "idle"]);

export const sessionListFilterSchema = z.enum(["live", "terminal", ...SESSION_STATUSES]);

export type SessionListFilter = z.infer<typeof sessionListFilterSchema>;

export const SESSION_OWNER_KINDS = ["user", "key"] as const;

export const sessionOwnerSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("user"), userId: idSchema }),
  z.strictObject({ kind: z.literal("key"), keyId: idSchema }),
]);

export type SessionOwner = z.infer<typeof sessionOwnerSchema>;

export const agentNameSchema = textSchema(MAX_AGENT_NAME_LENGTH);
export const sessionIntentSchema = textSchema(MAX_SESSION_INTENT_LENGTH);
export const hostnameSchema = textSchema(MAX_HOSTNAME_LENGTH);
export const gitBranchSchema = textSchema(MAX_GIT_BRANCH_LENGTH);

export const gitCommitSchema = z
  .string()
  .regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/, "Must be a full lowercase commit hash.");

export const checkpointSchema = markdownSchema(1536);
const activityCount = z.int().min(0).max(2147483647);
export const sessionSummarySchema = markdownSchema();

export const sessionSchema = z.strictObject({
  id: idSchema,
  projectId: idSchema,
  owner: sessionOwnerSchema,
  agent: agentNameSchema,
  intent: sessionIntentSchema,
  status: sessionStatusSchema,
  hostname: hostnameSchema.nullable(),
  gitBranch: gitBranchSchema.nullable(),
  gitCommit: gitCommitSchema.nullable(),
  attachedPlanId: idSchema.nullable(),
  attachedPlanKey: planKeySchema.nullable(),
  attachedTaskId: idSchema.nullable(),
  summary: sessionSummarySchema.nullable(),
  checkpoint: checkpointSchema.optional(),
  checkpointAt: timestampSchema.optional(),
  activityCount: activityCount.optional(),
  scopeComplete: z.boolean(),
  startedAt: timestampSchema,
  lastHeartbeatAt: timestampSchema,
  endedAt: timestampSchema.nullable(),
  updatedAt: timestampSchema,
});

export type Session = z.infer<typeof sessionSchema>;

export const sessionPageSchema = pageSchema(sessionSchema);

export type SessionPage = z.infer<typeof sessionPageSchema>;

export const startSessionInputSchema = z.strictObject({
  id: idSchema,
  sessionId: idSchema,
  agent: agentNameSchema,
  intent: sessionIntentSchema,
  hostname: hostnameSchema.optional(),
  gitBranch: gitBranchSchema.optional(),
  gitCommit: gitCommitSchema.optional(),
});

export type StartSessionInput = z.input<typeof startSessionInputSchema>;

export const startSessionOutputSchema = z.strictObject({
  session: sessionSchema,
  created: z.boolean(),
});

export type StartSessionOutput = z.infer<typeof startSessionOutputSchema>;

export const listSessionsInputSchema = z.strictObject({
  id: idSchema,
  status: sessionListFilterSchema.optional(),
  ...paginationInputShape,
});

export type ListSessionsInput = z.input<typeof listSessionsInputSchema>;

export const getSessionInputSchema = z.strictObject({
  id: idSchema,
  sessionId: idSchema,
});

export type GetSessionInput = z.input<typeof getSessionInputSchema>;

export const updateSessionInputSchema = z
  .strictObject({
    id: idSchema,
    sessionId: idSchema,
    agent: agentNameSchema.optional(),
    intent: sessionIntentSchema.optional(),
    hostname: hostnameSchema.nullable().optional(),
    gitBranch: gitBranchSchema.nullable().optional(),
    gitCommit: gitCommitSchema.nullable().optional(),
    checkpoint: checkpointSchema.optional(),
    activityCount: activityCount.optional(),
    status: liveSessionStatusSchema.optional(),
  })
  .refine(
    (input) =>
      [
        input.agent,
        input.intent,
        input.hostname,
        input.gitBranch,
        input.gitCommit,
        input.status,
        input.checkpoint,
        input.activityCount,
      ].some((value) => value !== undefined),
    "Provide at least one field to change.",
  );

export type UpdateSessionInput = z.input<typeof updateSessionInputSchema>;

export const sessionChangeOutputSchema = z.strictObject({
  session: sessionSchema,
  changed: z.boolean(),
});

export type SessionChangeOutput = z.infer<typeof sessionChangeOutputSchema>;

export const attachSessionInputSchema = z
  .strictObject({
    id: idSchema,
    sessionId: idSchema,
    planRef: planRefSchema.nullable(),
    taskId: idSchema.optional(),
  })
  .refine(
    (input) => input.taskId === undefined || input.planRef !== null,
    "A Task needs the Plan it belongs to.",
  );

export type AttachSessionInput = z.input<typeof attachSessionInputSchema>;

export const heartbeatSessionInputSchema = z.strictObject({
  id: idSchema,
  sessionId: idSchema,
  status: liveSessionStatusSchema.optional(),
});

export type HeartbeatSessionInput = z.input<typeof heartbeatSessionInputSchema>;

export const heartbeatSessionOutputSchema = z.strictObject({
  session: sessionSchema,
  previousStatus: sessionStatusSchema,
  renewedClaims: claimedTaskIdsSchema,
  releasedClaims: claimedTaskIdsSchema,
  leaseExpiresAt: timestampSchema.nullable(),
  collectionId: idSchema,
  historicalScopeComplete: z.boolean(),
});

export type HeartbeatSessionOutput = z.infer<typeof heartbeatSessionOutputSchema>;

export const endSessionInputSchema = z.strictObject({
  id: idSchema,
  sessionId: idSchema,
  summary: sessionSummarySchema,
});

export type EndSessionInput = z.input<typeof endSessionInputSchema>;

export const endSessionOutputSchema = z.strictObject({
  session: sessionSchema,
  changed: z.boolean(),
  releasedClaims: claimedTaskIdsSchema,
});

export type EndSessionOutput = z.infer<typeof endSessionOutputSchema>;

export const listSessionClaimsInputSchema = z.strictObject({
  id: idSchema,
  sessionId: idSchema,
  ...paginationInputShape,
});

export type ListSessionClaimsInput = z.input<typeof listSessionClaimsInputSchema>;
