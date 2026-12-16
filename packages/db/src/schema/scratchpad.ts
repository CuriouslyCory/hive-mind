import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  type PgTableExtraConfigValue,
  pgTable,
  text,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { bigserialString, createdAt, id, timestamptz, updatedAt } from "../columns.ts";
import { user } from "./auth.ts";
import { isSha256Hex, oneOf } from "./checks.ts";
import { agentSession, CREATOR_KINDS } from "./coordination.ts";
import { project } from "./project.ts";

export const STORED_SCRATCHPAD_KINDS = ["custom", "project_plan"] as const;
export type StoredScratchpadKind = (typeof STORED_SCRATCHPAD_KINDS)[number];

export const SCRATCHPAD_REVISION_CHANGES = ["created", "edited", "archived"] as const;
export type ScratchpadRevisionChange = (typeof SCRATCHPAD_REVISION_CHANGES)[number];

export type StoredScratchpadLink =
  | { kind: "plan"; planId: string; planKey: string }
  | { kind: "task"; taskId: string; planId: string }
  | { kind: "session"; sessionId: string }
  | { kind: "url"; url: string };

function actorColumns() {
  return {
    actorKind: text({ enum: CREATOR_KINDS }).notNull(),
    actorUserId: uuid().references(() => user.id, { onDelete: "restrict" }),
    actorKeyId: uuid(),
  };
}

function principalCheck(table: string, column: string) {
  return check(
    `${table}_${column}_check`,
    sql.raw(
      `(${column}_kind = 'user' and ${column}_user_id is not null and ${column}_key_id is null) or ` +
        `(${column}_kind = 'project_key' and ${column}_key_id is not null and ${column}_user_id is null)`,
    ),
  );
}

export const scratchpad = pgTable(
  "scratchpad",
  {
    id: id(),
    projectId: uuid()
      .notNull()
      .references(() => project.id, { onDelete: "restrict" }),
    key: text().notNull(),
    kind: text({ enum: STORED_SCRATCHPAD_KINDS }).notNull(),
    title: text().notNull(),
    purpose: text(),
    body: text().notNull().default(""),
    links: jsonb().$type<StoredScratchpadLink[]>().notNull().default([]),
    revision: integer().notNull(),
    pinnedPosition: integer(),
    archivedAt: timestamptz(),
    createdByKind: text({ enum: CREATOR_KINDS }).notNull(),
    createdByUserId: uuid().references(() => user.id, { onDelete: "restrict" }),
    createdByKeyId: uuid(),
    updatedByKind: text({ enum: CREATOR_KINDS }).notNull(),
    updatedByUserId: uuid().references(() => user.id, { onDelete: "restrict" }),
    updatedByKeyId: uuid(),
    updatedSessionId: uuid(),
    creationFingerprint: text().notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table): PgTableExtraConfigValue[] => [
    unique("scratchpad_project_id_key_unique").on(table.projectId, table.key),
    unique("scratchpad_id_project_id_unique").on(table.id, table.projectId),
    foreignKey({
      name: "scratchpad_updated_session_fk",
      columns: [table.updatedSessionId, table.projectId],
      foreignColumns: [agentSession.id, agentSession.projectId],
    }).onDelete("restrict"),
    index("scratchpad_project_id_pinned_position_idx")
      .on(table.projectId, table.pinnedPosition)
      .where(sql`${table.pinnedPosition} is not null`),
    check("scratchpad_kind_check", oneOf("kind", STORED_SCRATCHPAD_KINDS)),
    check(
      "scratchpad_key_check",
      sql.raw(
        "key ~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$' and length(key) <= 48 and " +
          "((kind = 'project_plan') = (key = 'project-plan')) and " +
          "(kind = 'project_plan' or key not in ('active-threads', 'issues-backlog'))",
      ),
    ),
    check("scratchpad_revision_check", sql.raw("revision >= 0")),
    check(
      "scratchpad_pinned_position_check",
      sql.raw(
        "pinned_position is null or (pinned_position >= 1 and kind = 'custom' and archived_at is null)",
      ),
    ),
    check("scratchpad_archived_check", sql.raw("archived_at is null or kind = 'custom'")),
    check("scratchpad_links_check", sql.raw("jsonb_typeof(links) = 'array'")),
    principalCheck("scratchpad", "created_by"),
    principalCheck("scratchpad", "updated_by"),
    check("scratchpad_creation_fingerprint_check", isSha256Hex("creation_fingerprint")),
  ],
);

export const scratchpadRevision = pgTable(
  "scratchpad_revision",
  {
    id: id(),
    projectId: uuid()
      .notNull()
      .references(() => project.id, { onDelete: "restrict" }),
    scratchpadId: uuid().notNull(),
    revision: integer().notNull(),
    change: text({ enum: SCRATCHPAD_REVISION_CHANGES }).notNull(),
    title: text().notNull(),
    purpose: text(),
    body: text().notNull(),
    links: jsonb().$type<StoredScratchpadLink[]>().notNull(),
    ...actorColumns(),
    actorSessionId: uuid(),
    createdAt: createdAt(),
  },
  (table): PgTableExtraConfigValue[] => [
    foreignKey({
      name: "scratchpad_revision_scratchpad_fk",
      columns: [table.scratchpadId, table.projectId],
      foreignColumns: [scratchpad.id, scratchpad.projectId],
    }).onDelete("restrict"),
    foreignKey({
      name: "scratchpad_revision_actor_session_fk",
      columns: [table.actorSessionId, table.projectId],
      foreignColumns: [agentSession.id, agentSession.projectId],
    }).onDelete("restrict"),
    unique("scratchpad_revision_scratchpad_id_revision_unique").on(
      table.scratchpadId,
      table.revision,
    ),
    check("scratchpad_revision_revision_check", sql.raw("revision >= 1")),
    check("scratchpad_revision_change_check", oneOf("change", SCRATCHPAD_REVISION_CHANGES)),
    principalCheck("scratchpad_revision", "actor"),
  ],
);

export const scratchpadNote = pgTable(
  "scratchpad_note",
  {
    id: id(),
    seq: bigserialString().notNull().unique("scratchpad_note_seq_unique"),
    projectId: uuid()
      .notNull()
      .references(() => project.id, { onDelete: "restrict" }),
    scratchpadId: uuid().notNull(),
    text: text().notNull(),
    links: jsonb().$type<StoredScratchpadLink[]>().notNull().default([]),
    ...actorColumns(),
    actorSessionId: uuid(),
    creationFingerprint: text().notNull(),
    createdAt: createdAt(),
  },
  (table): PgTableExtraConfigValue[] => [
    foreignKey({
      name: "scratchpad_note_scratchpad_fk",
      columns: [table.scratchpadId, table.projectId],
      foreignColumns: [scratchpad.id, scratchpad.projectId],
    }).onDelete("restrict"),
    foreignKey({
      name: "scratchpad_note_actor_session_fk",
      columns: [table.actorSessionId, table.projectId],
      foreignColumns: [agentSession.id, agentSession.projectId],
    }).onDelete("restrict"),
    index("scratchpad_note_scratchpad_id_seq_idx").on(table.scratchpadId, table.seq),
    principalCheck("scratchpad_note", "actor"),
    check("scratchpad_note_creation_fingerprint_check", isSha256Hex("creation_fingerprint")),
  ],
);

export type Scratchpad = typeof scratchpad.$inferSelect;
export type ScratchpadRevision = typeof scratchpadRevision.$inferSelect;
export type ScratchpadNote = typeof scratchpadNote.$inferSelect;
