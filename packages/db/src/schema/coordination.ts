import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  type PgTableExtraConfigValue,
  pgTable,
  text,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { createdAt, id, timestamptz, updatedAt } from "../columns.ts";
import { user } from "./auth.ts";
import { isSha256Hex, oneOf } from "./checks.ts";
import { project } from "./project.ts";

export const PLAN_STATUSES = ["draft", "active", "paused", "done", "abandoned"] as const;
export type PlanStatus = (typeof PLAN_STATUSES)[number];

export const TASK_STATUSES = ["todo", "in_progress", "blocked", "done"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const SESSION_STATUSES = ["active", "idle", "stale", "ended", "abandoned"] as const;
export type SessionStatus = (typeof SESSION_STATUSES)[number];

export const SESSION_OWNER_KINDS = ["user", "key"] as const;
export type SessionOwnerKind = (typeof SESSION_OWNER_KINDS)[number];

export const CREATOR_KINDS = ["user", "project_key"] as const;
export type CreatorKind = (typeof CREATOR_KINDS)[number];

function creatorColumns() {
  return {
    createdByKind: text({ enum: CREATOR_KINDS }).notNull(),
    createdByUserId: uuid().references(() => user.id, { onDelete: "restrict" }),
    createdByKeyId: uuid(),
  };
}

function creatorCheck(table: string) {
  return check(
    `${table}_created_by_check`,
    sql.raw(
      "(created_by_kind = 'user' and created_by_user_id is not null and created_by_key_id is null) or " +
        "(created_by_kind = 'project_key' and created_by_key_id is not null and created_by_user_id is null)",
    ),
  );
}

export const plan = pgTable(
  "plan",
  {
    id: id(),
    projectId: uuid()
      .notNull()
      .references(() => project.id, { onDelete: "restrict" }),
    number: integer().notNull(),
    title: text().notNull(),
    body: text().notNull().default(""),
    status: text({ enum: PLAN_STATUSES }).notNull().default("draft"),
    pausedAt: timestamptz(),
    ownerUserId: uuid().references(() => user.id, { onDelete: "set null" }),
    ...creatorColumns(),
    creationFingerprint: text().notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    unique("plan_project_id_number_unique").on(table.projectId, table.number),
    unique("plan_id_project_id_unique").on(table.id, table.projectId),
    index("plan_project_id_status_idx").on(table.projectId, table.status),
    check("plan_status_check", oneOf("status", PLAN_STATUSES)),
    check("plan_number_check", sql`${table.number} > 0`),
    check("plan_creation_fingerprint_check", isSha256Hex("creation_fingerprint")),
    creatorCheck("plan"),
  ],
);

export const task = pgTable(
  "task",
  {
    id: id(),
    projectId: uuid()
      .notNull()
      .references(() => project.id, { onDelete: "restrict" }),
    planId: uuid().notNull(),
    title: text().notNull(),
    position: integer().notNull(),
    status: text({ enum: TASK_STATUSES }).notNull().default("todo"),
    blockReason: text(),
    blockedAt: timestamptz(),
    claimedBySessionId: uuid(),
    claimedAt: timestamptz(),
    leaseExpiresAt: timestamptz(),
    ...creatorColumns(),
    creationFingerprint: text().notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table): PgTableExtraConfigValue[] => [
    foreignKey({
      name: "task_plan_fk",
      columns: [table.planId, table.projectId],
      foreignColumns: [plan.id, plan.projectId],
    }).onDelete("restrict"),
    foreignKey({
      name: "task_claimed_by_session_fk",
      columns: [table.claimedBySessionId, table.projectId],
      foreignColumns: [agentSession.id, agentSession.projectId],
    }).onDelete("restrict"),
    unique("task_id_project_id_unique").on(table.id, table.projectId),
    unique("task_id_plan_id_project_id_unique").on(table.id, table.planId, table.projectId),
    index("task_plan_id_position_idx").on(table.planId, table.position),
    index("task_project_id_status_idx").on(table.projectId, table.status),
    index("task_claimed_by_session_id_idx")
      .on(table.claimedBySessionId)
      .where(sql`${table.claimedBySessionId} is not null`),
    index("task_project_id_lease_expires_at_idx")
      .on(table.projectId, table.leaseExpiresAt)
      .where(sql`${table.leaseExpiresAt} is not null`),
    check("task_status_check", oneOf("status", TASK_STATUSES)),
    check(
      "task_claim_check",
      sql.raw(
        "(claimed_by_session_id is null and claimed_at is null and lease_expires_at is null) or " +
          "(claimed_by_session_id is not null and claimed_at is not null and lease_expires_at is not null)",
      ),
    ),
    check(
      "task_done_unclaimed_check",
      sql.raw("status <> 'done' or claimed_by_session_id is null"),
    ),
    check("task_block_reason_check", sql.raw("(status = 'blocked') = (block_reason is not null)")),
    check("task_creation_fingerprint_check", isSha256Hex("creation_fingerprint")),
    creatorCheck("task"),
  ],
);

export const agentSession = pgTable(
  "agent_session",
  {
    id: id(),
    projectId: uuid()
      .notNull()
      .references(() => project.id, { onDelete: "restrict" }),
    ownerKind: text({ enum: SESSION_OWNER_KINDS }).notNull(),
    userId: uuid().references(() => user.id, { onDelete: "restrict" }),
    keyId: uuid(),
    status: text({ enum: SESSION_STATUSES }).notNull().default("active"),
    agent: text().notNull(),
    intent: text().notNull(),
    machine: text(),
    gitBranch: text(),
    gitCommit: text(),
    worktreePath: text(),
    attachedPlanId: uuid(),
    attachedTaskId: uuid(),
    lastHeartbeatAt: timestamptz().notNull().defaultNow(),
    endedAt: timestamptz(),
    checkpoint: text(),
    checkpointAt: timestamptz(),
    activityCount: integer(),
    summary: text(),
    summaryFingerprint: text(),
    collectionId: uuid(),
    collectionExpectedBatches: integer(),
    collectionPathCount: integer(),
    collectionContentHash: text(),
    collectionOmittedPathCount: integer(),
    collectionComplete: boolean().notNull().default(false),
    scopeHistoryIncomplete: boolean().notNull().default(false),
    creationFingerprint: text().notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table): PgTableExtraConfigValue[] => [
    unique("agent_session_id_project_id_unique").on(table.id, table.projectId),
    foreignKey({
      name: "agent_session_attached_plan_fk",
      columns: [table.attachedPlanId, table.projectId],
      foreignColumns: [plan.id, plan.projectId],
    }).onDelete("restrict"),
    foreignKey({
      name: "agent_session_attached_task_fk",
      columns: [table.attachedTaskId, table.attachedPlanId, table.projectId],
      foreignColumns: [task.id, task.planId, task.projectId],
    }).onDelete("restrict"),
    index("agent_session_project_id_status_idx").on(table.projectId, table.status),
    index("agent_session_project_id_last_heartbeat_at_idx").on(
      table.projectId,
      table.lastHeartbeatAt,
    ),
    index("agent_session_user_id_idx").on(table.userId),
    index("agent_session_key_id_idx").on(table.keyId),
    check("agent_session_status_check", oneOf("status", SESSION_STATUSES)),
    check(
      "agent_session_owner_check",
      sql.raw(
        "(owner_kind = 'user' and user_id is not null and key_id is null) or " +
          "(owner_kind = 'key' and key_id is not null and user_id is null)",
      ),
    ),
    check(
      "agent_session_attached_task_check",
      sql.raw("attached_task_id is null or attached_plan_id is not null"),
    ),
    check(
      "agent_session_ended_check",
      sql.raw("(status in ('ended', 'abandoned')) = (ended_at is not null)"),
    ),
    check(
      "agent_session_summary_check",
      sql.raw(
        "(summary is null and summary_fingerprint is null) or " +
          "(summary is not null and summary_fingerprint ~ '^[0-9a-f]{64}$')",
      ),
    ),
    check(
      "agent_session_collection_manifest_check",
      sql.raw(
        "(collection_expected_batches is null and collection_path_count is null and collection_content_hash is null) or " +
          "(collection_id is not null and collection_expected_batches >= 0 and collection_path_count >= 0 " +
          "and collection_content_hash is not null)",
      ),
    ),
    check(
      "agent_session_collection_omitted_check",
      sql.raw("collection_omitted_path_count is null or collection_omitted_path_count >= 0"),
    ),
    check(
      "agent_session_collection_complete_check",
      sql.raw("not collection_complete or collection_content_hash is not null"),
    ),
    check("agent_session_creation_fingerprint_check", isSha256Hex("creation_fingerprint")),
  ],
);

export type Plan = typeof plan.$inferSelect;
export type Task = typeof task.$inferSelect;
export type AgentSession = typeof agentSession.$inferSelect;
