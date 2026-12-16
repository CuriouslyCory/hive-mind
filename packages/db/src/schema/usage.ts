import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  uuid,
} from "drizzle-orm/pg-core";
import { createdAt } from "../columns.ts";
import { agentSession } from "./coordination.ts";
import { project } from "./project.ts";

export const tokenUsage = pgTable(
  "token_usage",
  {
    projectId: uuid()
      .notNull()
      .references(() => project.id, { onDelete: "restrict" }),
    measurementId: uuid().notNull(),
    sessionId: uuid(),
    createdAt: createdAt(),
    source: text().notNull(),
    encoding: text().notNull(),
    contextTokens: integer().notNull(),
    reportTokens: integer().notNull(),
    overlaps: integer().notNull(),
    heldSteps: integer().notNull(),
    handoffs: integer().notNull(),
    avoided: text(),
  },
  (table) => [
    primaryKey({ columns: [table.projectId, table.measurementId] }),
    foreignKey({
      columns: [table.sessionId, table.projectId],
      foreignColumns: [agentSession.id, agentSession.projectId],
    }).onDelete("restrict"),
    index("token_usage_project_time_idx").on(table.projectId, table.createdAt),
    index("token_usage_session_time_idx").on(table.sessionId, table.createdAt),
    check(
      "token_usage_counts_check",
      sql`${table.contextTokens} >= 0 and ${table.reportTokens} >= 0 and ${table.overlaps} >= 0 and ${table.heldSteps} >= 0 and ${table.handoffs} >= 0`,
    ),
  ],
);
