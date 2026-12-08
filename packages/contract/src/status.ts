import { z } from "zod";
import { countSchema, idSchema, timestampSchema } from "./common.ts";
import { planSummarySchema } from "./plan.ts";
import { MAX_DECLARED_SCOPES_PER_SESSION, overlapSchema, scopeSchema } from "./scope.ts";
import { sessionSchema } from "./session.ts";
import { taskSchema } from "./task.ts";

export const MAX_STATUS_SECTION_ITEMS = 20;

export const getProjectStatusInputSchema = z.strictObject({
  id: idSchema,
  sessionId: idSchema.optional(),
});

export type GetProjectStatusInput = z.input<typeof getProjectStatusInputSchema>;

export const liveSessionEntrySchema = z.strictObject({
  session: sessionSchema,
  declaredScopes: z.array(scopeSchema).max(MAX_DECLARED_SCOPES_PER_SESSION),
  touchedScopeCount: countSchema,
  claimCount: countSchema,
});

export type LiveSessionEntry = z.infer<typeof liveSessionEntrySchema>;

function section<T extends z.ZodType>(item: T) {
  return z.array(item).max(MAX_STATUS_SECTION_ITEMS);
}

export const projectStatusSchema = z.strictObject({
  projectId: idSchema,
  asOf: timestampSchema,
  selectedSessionId: idSchema.nullable(),
  activePlans: section(planSummarySchema),
  liveSessions: section(liveSessionEntrySchema),
  myClaims: section(taskSchema),
  recentTerminalSessions: section(sessionSchema),
  overlaps: section(overlapSchema),
  complete: z.strictObject({
    activePlans: z.boolean(),
    liveSessions: z.boolean(),
    myClaims: z.boolean(),
    recentTerminalSessions: z.boolean(),
    overlaps: z.boolean(),
  }),
});

export type ProjectStatus = z.infer<typeof projectStatusSchema>;
