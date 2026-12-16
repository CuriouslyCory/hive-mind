import { z } from "zod";
import { actorSchema } from "./auth.ts";
import { idSchema, markdownSchema, textSchema, timestampSchema } from "./common.ts";
import { evidenceUrlSchema } from "./evidence.ts";
import {
  actorSessionInputShape,
  planKeySchema,
  planRefSchema,
  planStatusSchema,
  planTitleSchema,
} from "./plan.ts";
import { declaredScopePatternSchema } from "./scope.ts";
import { taskClaimSchema, taskStatusSchema } from "./task.ts";

export const backlogKeySchema = z
  .string()
  .max(48)
  .regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/);
const key = backlogKeySchema;
const revision = z.int().min(0).max(2147483647);
const position = z.int().positive().max(120);
const rationale = markdownSchema(1024);
export const githubRepositorySchema = z
  .string()
  .max(140)
  .regex(/^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?\/[a-zA-Z0-9_.-]{1,100}$/)
  .refine((value) => ![".", ".."].includes(value.split("/")[1] ?? ""));
const source = z.strictObject({
  repository: githubRepositorySchema,
  number: z.int().positive(),
  state: z.enum(["open", "closed"]),
  checkedAt: timestampSchema,
});
export const MAX_BACKLOG_BODY_BYTES = 256 * 1024;
const nodeId = z.string().regex(/^[a-zA-Z0-9_=-]{1,128}$/);
const label = textSchema(64);
const number = z.int().positive();
export const githubFieldsSchema = z
  .array(z.enum(["dependencies", "labels", "pulls"]))
  .max(3)
  .refine((items) => new Set(items).size === items.length);
export const githubBindingSchema = z.strictObject({
  repository: githubRepositorySchema,
  repositoryId: nodeId,
  fields: githubFieldsSchema,
});
const policy = z.strictObject({
  phase: key,
  order: z.array(number).max(120),
  labels: z.array(label).max(32),
  template: key.optional(),
});
const observation = z.strictObject({
  issueId: nodeId,
  updatedAt: timestampSchema,
  contentHash: z.string().regex(/^[a-f0-9]{64}$/),
  labels: z.array(label).max(32),
  blockedBy: z.array(number).max(32),
  externalBlocker: z.boolean(),
  pulls: z.array(z.strictObject({ number, state: z.enum(["open", "closed", "merged"]) })).max(32),
});
export const githubIssueSchema = observation.extend({
  number,
  title: planTitleSchema,
  state: source.shape.state,
});
export type GithubIssue = z.infer<typeof githubIssueSchema>;
const failure = z.enum([
  "rate-limited",
  "inaccessible",
  "incomplete",
  "provider-unavailable",
  "reconciliation-failed",
  "identity-mismatch",
  "interrupted",
]);
export const githubSyncSchema = githubBindingSchema.extend({
  policy,
  enabled: z.boolean(),
  cursor: timestampSchema.nullable(),
  lastSuccess: timestampSchema.nullable(),
  lease: z.strictObject({ id: idSchema, expiresAt: timestampSchema, owner: z.string() }).nullable(),
  error: failure.nullable(),
  changes: z.array(z.strictObject({ key, reason: textSchema(256) })).max(120),
});
export type GithubSync = z.infer<typeof githubSyncSchema>;
const github = { key: z.literal("github") };
const dependency = z
  .string()
  .max(97)
  .refine(
    (value) =>
      value.split("/").length <= 2 && value.split("/").every((part) => key.safeParse(part).success),
  );
const spec = z.strictObject({
  key,
  brief: markdownSchema(2048),
  finish: markdownSchema(1024),
  scopes: z.array(declaredScopePatternSchema).max(16).optional(),
  requires: z.array(dependency).max(16).optional(),
  gate: z
    .strictObject({ kind: z.enum(["decision", "verification"]), reason: textSchema(280) })
    .optional(),
});
const stepInput = spec.extend({ taskId: idSchema.optional() });
const template = z.strictObject({ key, steps: z.array(spec).min(1).max(16) });
const link = { key, stepKey: key, url: evidenceUrlSchema };
export const backlogChangeSchema = z.discriminatedUnion("op", [
  githubBindingSchema.extend({
    ...github,
    op: z.literal("githubConfigure"),
    enabled: z.boolean(),
    policy: policy.optional(),
  }),
  z.strictObject({ ...github, op: z.literal("githubStart"), scanId: idSchema, force: z.boolean() }),
  z.strictObject({ ...github, op: z.literal("githubFail"), scanId: idSchema, error: failure }),
  githubBindingSchema.extend({
    ...github,
    op: z.literal("githubSync"),
    scanId: idSchema,
    issues: z.array(githubIssueSchema).max(120),
    cursor: timestampSchema.nullable(),
  }),
  z.strictObject({ op: z.literal("githubReviewed"), key }),
  z.strictObject({
    op: z.literal("phase"),
    key,
    title: planTitleSchema,
    position: position.optional(),
  }),
  template.extend({ op: z.literal("template") }),
  z
    .strictObject({
      op: z.literal("importIssue"),
      key,
      phase: key,
      title: planTitleSchema,
      rationale,
      source: source.optional(),
      planRef: planRefSchema.optional(),
      steps: z.array(stepInput).min(1).max(16).optional(),
      template: key.optional(),
    })
    .refine((value) => !(value.steps && value.template), "Choose steps or a template."),
  z.strictObject({ op: z.literal("refresh"), key, source, title: planTitleSchema }),
  z.strictObject({ op: z.literal("edit"), key, title: planTitleSchema.optional(), rationale }),
  z.strictObject({ op: z.literal("move"), key, phase: key, position }),
  z.strictObject({ op: z.literal("moveStep"), key, stepKey: key, position }),
  z.strictObject({ op: z.literal("append"), key, step: stepInput }),
  z.strictObject({ op: z.literal("review"), key, step: spec, reviewed: z.literal(true) }),
  z.strictObject({ op: z.literal("evidence"), ...link }),
  z.strictObject({ op: z.literal("resolve"), ...link }),
]);
export const changeBacklogInputSchema = z.strictObject({
  id: idSchema,
  expectedRevision: revision,
  change: backlogChangeSchema,
  ...actorSessionInputShape,
});
export type ChangeBacklogInput = z.input<typeof changeBacklogInputSchema>;
export const changeBacklogOutputSchema = z.strictObject({ revision, changed: z.boolean() });

const storedStep = spec.extend({
  taskId: idSchema,
  evidence: z.array(evidenceUrlSchema).max(16),
  resolution: z
    .strictObject({ userId: idSchema, at: timestampSchema, url: evidenceUrlSchema, revision })
    .nullable(),
});
const liveStep = storedStep.extend({
  status: taskStatusSchema,
  planStatus: planStatusSchema,
  blockedReason: z.string().max(512).nullable(),
  claim: taskClaimSchema.nullable(),
  ready: z.boolean(),
  waiting: z.string().max(512).nullable(),
  recovery: z.strictObject({ sessionId: idSchema, at: timestampSchema }).nullable(),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});
const entryDetails = z.strictObject({
  github: observation
    .extend({
      pinned: z.boolean(),
      review: z.enum(["match", "scope"]).nullable(),
      priority: textSchema(256),
    })
    .optional(),

  key,
  title: planTitleSchema,
  rationale,
  source: source.extend({ url: evidenceUrlSchema }).nullable(),
  planId: idSchema,
  planKey: planKeySchema,
});
function snapshot<T extends z.ZodType>(step: T) {
  const entry = entryDetails.extend({ steps: z.array(step).min(1).max(16) });
  return z.strictObject({
    github: githubSyncSchema.optional(),
    templates: z.array(template).max(16),
    phases: z
      .array(z.strictObject({ key, title: planTitleSchema, entries: z.array(entry).max(120) }))
      .max(32),
  });
}
export const availableBacklogSchema = snapshot(liveStep).extend({
  kind: z.literal("issues_backlog"),
  available: z.literal(true),
  refresh: z
    .strictObject({
      stale: z.boolean(),
      partial: z.boolean(),
      running: z.boolean(),
      error: failure.nullable(),
      actionable: z.array(key).max(120),
    })
    .optional(),
  asOf: timestampSchema,
  revision,
});
export const issuesBacklogViewSchema = z.discriminatedUnion("available", [
  z.strictObject({ kind: z.literal("issues_backlog"), available: z.literal(false) }),
  availableBacklogSchema,
]);
export type IssuesBacklogView = z.infer<typeof issuesBacklogViewSchema>;
export const backlogHistoryInputSchema = z.strictObject({
  id: idSchema,
  revision: z
    .union([
      revision,
      z
        .string()
        .regex(/^[1-9][0-9]{0,9}$/)
        .transform(Number)
        .pipe(revision),
    ])
    .optional(),
});
export const backlogHistorySchema = z.strictObject({
  revision,
  snapshot: snapshot(storedStep),
  eventId: idSchema,
  actor: actorSchema,
  actorSessionId: idSchema.nullable(),
  createdAt: timestampSchema,
  op: textSchema(32),
  stepKey: key.nullable(),
  key,
});

export const stepRefSchema = dependency.refine((value) => value.includes("/"));
export const recommendInputSchema = z.strictObject({
  id: idSchema,
  limit: z
    .union([
      z.int().min(1).max(3),
      z
        .string()
        .regex(/^[123]$/)
        .transform(Number),
    ])
    .optional(),
});
export const pickupInputSchema = z.strictObject({
  id: idSchema,
  sessionId: idSchema,
  requestId: idSchema,
  target: stepRefSchema.optional(),
});
export const noWorkSchema = z.strictObject({
  reason: z.string().max(1024),
  nextCheck: z.string().max(512),
});
const work = z.strictObject({
  ref: stepRefSchema,
  phase: key,
  priority: position,
  entry: entryDetails,
  step: liveStep,
  external: z.enum(["local", "fresh", "stale"]),
  scope: z.strictObject({
    gaps: z.array(z.string()).max(8),
    overlap: z
      .strictObject({
        pattern: declaredScopePatternSchema,
        against: z.string(),
        source: z.enum(["declared", "touched"]),
        value: z.string(),
        witness: z.string(),
      })
      .nullable(),
  }),
  handoff: z.strictObject({ intent: z.string(), summary: markdownSchema().nullable() }).nullable(),
  prerequisites: z
    .array(z.strictObject({ ref: stepRefSchema, evidence: z.array(evidenceUrlSchema).max(16) }))
    .max(16),
});
export const recommendationsSchema = z.strictObject({
  asOf: timestampSchema,
  revision,
  recommendations: z.array(work).max(3),
  skipped: z.array(noWorkSchema.extend({ ref: stepRefSchema, priority: position })).max(120),
  noWork: noWorkSchema.nullable(),
});
export const pickupSchema = z.strictObject({
  asOf: timestampSchema,
  revision,
  requestId: idSchema,
  replayed: z.boolean(),
  picked: work.nullable(),
  noWork: noWorkSchema.nullable(),
});
