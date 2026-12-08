import { z } from "zod";
import { actorSchema } from "./auth.ts";
import {
  countSchema,
  idSchema,
  markdownSchema,
  pageSchema,
  paginationInputShape,
  textSchema,
  timestampSchema,
  trimmedTextSchema,
} from "./common.ts";

export const MAX_PLAN_TITLE_LENGTH = 120;

export const PLAN_STATUSES = ["draft", "active", "paused", "done", "abandoned"] as const;

export const planStatusSchema = z.enum(PLAN_STATUSES);

export type PlanStatus = z.infer<typeof planStatusSchema>;

export const initialPlanStatusSchema = z.enum(["draft", "active"]);

export const targetPlanStatusSchema = z.enum(["active", "paused", "done", "abandoned"]);

export const planKeySchema = z
  .string()
  .max(14)
  .regex(/^PLAN-[1-9][0-9]{0,8}$/, "Must be a Plan key such as PLAN-12.");

export const planRefSchema = z.union([idSchema, planKeySchema]);

export type PlanRef = z.infer<typeof planRefSchema>;

export const planTitleSchema = textSchema(MAX_PLAN_TITLE_LENGTH);

export const planBodySchema = markdownSchema();

export const MAX_DECISION_TEXT_LENGTH = 500;

export const decisionTextSchema = trimmedTextSchema(MAX_DECISION_TEXT_LENGTH);

export const planProgressSchema = z.strictObject({
  total: countSchema,
  todo: countSchema,
  inProgress: countSchema,
  blocked: countSchema,
  done: countSchema,
});

export type PlanProgress = z.infer<typeof planProgressSchema>;

const planSummaryShape = {
  id: idSchema,
  projectId: idSchema,
  key: planKeySchema,
  title: planTitleSchema,
  status: planStatusSchema,
  ownerUserId: idSchema.nullable(),
  createdBy: actorSchema,
  progress: planProgressSchema,
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
};

export const planSummarySchema = z.strictObject(planSummaryShape);

export type PlanSummary = z.infer<typeof planSummarySchema>;

export const planSchema = z.strictObject({
  ...planSummaryShape,
  body: planBodySchema.nullable(),
});

export type Plan = z.infer<typeof planSchema>;

export const actorSessionInputShape = {
  sessionId: idSchema.optional(),
};

export const createPlanInputSchema = z.strictObject({
  id: idSchema,
  planId: idSchema,
  title: planTitleSchema,
  body: planBodySchema.optional(),
  status: initialPlanStatusSchema.optional(),
  ...actorSessionInputShape,
});

export type CreatePlanInput = z.input<typeof createPlanInputSchema>;

export const createPlanOutputSchema = z.strictObject({
  plan: planSchema,
  created: z.boolean(),
});

export type CreatePlanOutput = z.infer<typeof createPlanOutputSchema>;

export const listPlansInputSchema = z.strictObject({
  id: idSchema,
  status: planStatusSchema.optional(),
  ...paginationInputShape,
});

export type ListPlansInput = z.input<typeof listPlansInputSchema>;

export const planPageSchema = pageSchema(planSummarySchema);

export type PlanPage = z.infer<typeof planPageSchema>;

export const getPlanInputSchema = z.strictObject({
  id: idSchema,
  planRef: planRefSchema,
});

export type GetPlanInput = z.input<typeof getPlanInputSchema>;

export const updatePlanInputSchema = z
  .strictObject({
    id: idSchema,
    planRef: planRefSchema,
    title: planTitleSchema.optional(),
    body: planBodySchema.nullable().optional(),
    ...actorSessionInputShape,
  })
  .refine(
    (input) => input.title !== undefined || input.body !== undefined,
    "Provide a title or a body.",
  );

export type UpdatePlanInput = z.input<typeof updatePlanInputSchema>;

export const updatePlanOutputSchema = z.strictObject({
  plan: planSchema,
  changed: z.boolean(),
});

export type UpdatePlanOutput = z.infer<typeof updatePlanOutputSchema>;

export const setPlanStatusInputSchema = z.strictObject({
  id: idSchema,
  planRef: planRefSchema,
  status: targetPlanStatusSchema,
  ...actorSessionInputShape,
});

export type SetPlanStatusInput = z.input<typeof setPlanStatusInputSchema>;

export const setPlanStatusOutputSchema = z.strictObject({
  plan: planSchema,
  changed: z.boolean(),
  releasedClaimCount: countSchema,
});

export type SetPlanStatusOutput = z.infer<typeof setPlanStatusOutputSchema>;
