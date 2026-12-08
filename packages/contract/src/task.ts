import { z } from "zod";
import {
  boundedListSchema,
  countSchema,
  idSchema,
  MAX_PAGE_LIMIT,
  markdownSchema,
  pageSchema,
  paginationInputShape,
  textSchema,
  timestampSchema,
} from "./common.ts";
import { actorSessionInputShape, planKeySchema, planRefSchema } from "./plan.ts";

export const MAX_TASK_TITLE_LENGTH = 120;

export const TASK_STATUSES = ["todo", "in_progress", "blocked", "done"] as const;

export const taskStatusSchema = z.enum(TASK_STATUSES);

export type TaskStatus = z.infer<typeof taskStatusSchema>;

export const taskTitleSchema = textSchema(MAX_TASK_TITLE_LENGTH);

export const blockReasonSchema = markdownSchema();

export const taskClaimSchema = z.strictObject({
  sessionId: idSchema,
  claimedAt: timestampSchema,
  leaseExpiresAt: timestampSchema,
});

export type TaskClaim = z.infer<typeof taskClaimSchema>;

export const taskSchema = z.strictObject({
  id: idSchema,
  projectId: idSchema,
  planId: idSchema,
  planKey: planKeySchema,
  title: taskTitleSchema,
  status: taskStatusSchema,
  position: countSchema,
  claim: taskClaimSchema.nullable(),
  blockedReason: blockReasonSchema.nullable(),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});

export type Task = z.infer<typeof taskSchema>;

export const taskPageSchema = pageSchema(taskSchema);

export type TaskPage = z.infer<typeof taskPageSchema>;

export const addTaskInputSchema = z.strictObject({
  id: idSchema,
  planRef: planRefSchema,
  taskId: idSchema,
  title: taskTitleSchema,
  ...actorSessionInputShape,
});

export type AddTaskInput = z.input<typeof addTaskInputSchema>;

export const addTaskOutputSchema = z.strictObject({
  task: taskSchema,
  created: z.boolean(),
});

export type AddTaskOutput = z.infer<typeof addTaskOutputSchema>;

export const listPlanTasksInputSchema = z.strictObject({
  id: idSchema,
  planRef: planRefSchema,
  status: taskStatusSchema.optional(),
  ...paginationInputShape,
});

export type ListPlanTasksInput = z.input<typeof listPlanTasksInputSchema>;

const taskActionInputShape = {
  id: idSchema,
  taskId: idSchema,
  sessionId: idSchema,
};

export const claimTaskInputSchema = z.strictObject({
  ...taskActionInputShape,
  steal: z.boolean().optional(),
});

export type ClaimTaskInput = z.input<typeof claimTaskInputSchema>;

export const releaseTaskInputSchema = z.strictObject(taskActionInputShape);

export type ReleaseTaskInput = z.input<typeof releaseTaskInputSchema>;

export const startTaskInputSchema = z.strictObject(taskActionInputShape);

export type StartTaskInput = z.input<typeof startTaskInputSchema>;

export const blockTaskInputSchema = z.strictObject({
  ...taskActionInputShape,
  reason: blockReasonSchema,
});

export type BlockTaskInput = z.input<typeof blockTaskInputSchema>;

export const completeTaskInputSchema = z.strictObject(taskActionInputShape);

export type CompleteTaskInput = z.input<typeof completeTaskInputSchema>;

export const taskActionOutputSchema = z.strictObject({
  task: taskSchema,
  changed: z.boolean(),
});

export type TaskActionOutput = z.infer<typeof taskActionOutputSchema>;

export const claimTaskOutputSchema = z.strictObject({
  task: taskSchema,
  changed: z.boolean(),
  stolenFromSessionId: idSchema.nullable(),
});

export type ClaimTaskOutput = z.infer<typeof claimTaskOutputSchema>;

export const claimedTaskIdsSchema = boundedListSchema(idSchema, MAX_PAGE_LIMIT);

export type ClaimedTaskIds = z.infer<typeof claimedTaskIdsSchema>;

export const MAX_CONFLICT_INTENT_LENGTH = 200;

export function taskClaimConflictMessage(holder: { sessionId: string; intent: string }): string {
  const codePoints = [...holder.intent];
  const intent =
    codePoints.length > MAX_CONFLICT_INTENT_LENGTH
      ? `${codePoints.slice(0, MAX_CONFLICT_INTENT_LENGTH - 1).join("")}…`
      : holder.intent;
  return `The Task is claimed by Session ${holder.sessionId} (intent: ${JSON.stringify(intent)}).`;
}
