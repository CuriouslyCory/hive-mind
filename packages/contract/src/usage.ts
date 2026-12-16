import { z } from "zod";
import { countSchema, idSchema, timestampSchema } from "./common.ts";

export const USAGE_HEADER = "x-hivemind-usage";
export const TOKEN_ENCODING = "o200k_base";
export const avoidedWorkSchema = z.enum(["conflict", "duplicate-work", "exploration"]);
export const usageSourceSchema = z.enum([
  "hook start",
  "hook prompt",
  "hook child",
  "hook adapter",
  "hook pickup conflict",
  "briefing",
  "status",
  "status brief",
  "scope check",
  "backlog show",
  "backlog recommend",
  "backlog pickup",
  "checkpoint",
  "session start",
  "session update",
  "session heartbeat",
  "session end",
  "plan log",
  "plan decide",
  "pad note",
  "task block",
]);

export const recordUsageInputSchema = z.strictObject({
  id: idSchema,
  measurementId: idSchema,
  sessionId: idSchema.optional(),
  source: usageSourceSchema,
  encoding: z.literal(TOKEN_ENCODING),
  contextTokens: countSchema.max(8_388_608),
  reportTokens: countSchema.max(65_536),
  overlaps: countSchema.max(2000),
  heldSteps: countSchema.max(100),
  handoffs: countSchema.max(100),
  avoided: avoidedWorkSchema.optional(),
});

export type RecordUsageInput = z.input<typeof recordUsageInputSchema>;
export const recordUsageOutputSchema = z.strictObject({ recorded: z.boolean() });

export const usageReportInputSchema = z.strictObject({
  id: idSchema,
  sessionId: idSchema.optional(),
  since: timestampSchema.optional(),
  until: timestampSchema.optional(),
});
export type UsageReportInput = z.input<typeof usageReportInputSchema>;

export const usageReportSchema = z.strictObject({
  projectId: idSchema,
  rows: z.array(
    z.strictObject({
      source: z.string(),
      encoding: z.string(),
      measurements: countSchema,
      contextTokens: countSchema,
      reportTokens: countSchema,
      overlaps: countSchema,
      heldSteps: countSchema,
      handoffs: countSchema,
      reportedConflictsAvoided: countSchema,
      reportedDuplicatesAvoided: countSchema,
      reportedExplorationsAvoided: countSchema,
    }),
  ),
});
export type UsageReport = z.infer<typeof usageReportSchema>;
