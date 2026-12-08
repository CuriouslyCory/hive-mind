import { sql } from "drizzle-orm";
import { check, foreignKey, index, integer, jsonb, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { bigserialString, createdAt, id, timestamptz, xid8 } from "../columns.ts";
import { user } from "./auth.ts";
import { oneOf } from "./checks.ts";
import { agentSession, plan, task } from "./coordination.ts";
import { project } from "./project.ts";

export const EVENT_ACTOR_KINDS = ["user", "project_key", "system"] as const;
export type EventActorKind = (typeof EVENT_ACTOR_KINDS)[number];

export const event = pgTable(
  "event",
  {
    id: id(),
    seq: bigserialString().notNull().unique("event_seq_unique"),
    writerXid: xid8().notNull().default(sql`pg_current_xact_id()`),
    projectId: uuid()
      .notNull()
      .references(() => project.id, { onDelete: "restrict" }),
    type: text().notNull(),
    payloadVersion: integer().notNull(),
    payload: jsonb().notNull(),
    actorKind: text({ enum: EVENT_ACTOR_KINDS }).notNull(),
    actorUserId: uuid().references(() => user.id, { onDelete: "restrict" }),
    actorKeyId: uuid(),
    actorSessionId: uuid(),
    planId: uuid(),
    taskId: uuid(),
    sessionId: uuid(),
    effectiveAt: timestamptz().notNull(),
    creationFingerprint: text(),
    createdAt: createdAt(),
  },
  (table) => [
    foreignKey({
      name: "event_actor_session_fk",
      columns: [table.actorSessionId, table.projectId],
      foreignColumns: [agentSession.id, agentSession.projectId],
    }).onDelete("restrict"),
    foreignKey({
      name: "event_plan_fk",
      columns: [table.planId, table.projectId],
      foreignColumns: [plan.id, plan.projectId],
    }).onDelete("restrict"),
    foreignKey({
      name: "event_task_fk",
      columns: [table.taskId, table.projectId],
      foreignColumns: [task.id, task.projectId],
    }).onDelete("restrict"),
    foreignKey({
      name: "event_session_fk",
      columns: [table.sessionId, table.projectId],
      foreignColumns: [agentSession.id, agentSession.projectId],
    }).onDelete("restrict"),
    index("event_project_id_seq_idx").on(table.projectId, table.seq),
    index("event_project_id_writer_xid_seq_idx").on(table.projectId, table.writerXid, table.seq),
    index("event_plan_id_seq_idx").on(table.planId, table.seq),
    index("event_task_id_seq_idx").on(table.taskId, table.seq),
    index("event_session_id_seq_idx").on(table.sessionId, table.seq),
    index("event_actor_session_id_seq_idx").on(table.actorSessionId, table.seq),
    index("event_project_id_type_effective_at_idx").on(
      table.projectId,
      table.type,
      table.effectiveAt,
    ),
    check("event_actor_kind_check", oneOf("actor_kind", EVENT_ACTOR_KINDS)),
    check(
      "event_actor_check",
      sql.raw(
        "(actor_kind = 'user' and actor_user_id is not null and actor_key_id is null) or " +
          "(actor_kind = 'project_key' and actor_key_id is not null and actor_user_id is null) or " +
          "(actor_kind = 'system' and actor_user_id is null and actor_key_id is null and actor_session_id is null)",
      ),
    ),
    check("event_payload_version_check", sql`${table.payloadVersion} > 0`),
    check(
      "event_creation_fingerprint_check",
      sql.raw("creation_fingerprint is null or creation_fingerprint ~ '^[0-9a-f]{64}$'"),
    ),
  ],
);

export type Event = typeof event.$inferSelect;
