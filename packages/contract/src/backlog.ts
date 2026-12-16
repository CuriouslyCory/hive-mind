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
const source = z.strictObject({
  repository: z
    .string()
    .max(140)
    .regex(/^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?\/[a-zA-Z0-9_.-]{1,100}$/)
    .refine((value) => ![".", ".."].includes(value.split("/")[1] ?? "")),
  number: z.int().positive(),
  state: z.enum(["open", "closed"]),
  checkedAt: timestampSchema,
});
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
function snapshot<T extends z.ZodType>(step: T) {
  const entry = z.strictObject({
    key,
    title: planTitleSchema,
    rationale,
    source: source.extend({ url: evidenceUrlSchema }).nullable(),
    planId: idSchema,
    planKey: planKeySchema,
    steps: z.array(step).min(1).max(16),
  });
  return z.strictObject({
    templates: z.array(template).max(16),
    phases: z
      .array(z.strictObject({ key, title: planTitleSchema, entries: z.array(entry).max(120) }))
      .max(32),
  });
}
export const availableBacklogSchema = snapshot(liveStep).extend({
  kind: z.literal("issues_backlog"),
  available: z.literal(true),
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
