import { sql } from "drizzle-orm";
import {
  check,
  date,
  foreignKey,
  integer,
  jsonb,
  pgTable,
  text,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { createdAt, id, timestamptz, updatedAt } from "../columns.ts";
import { user } from "./auth.ts";
import { isSha256Hex, oneOf } from "./checks.ts";
import { agentSession, CREATOR_KINDS } from "./coordination.ts";
import { project } from "./project.ts";

export const ADR_STATUSES = ["proposed", "accepted", "superseded", "deprecated"] as const;
export type AdrStatus = (typeof ADR_STATUSES)[number];

export const ADR_STATES = ["reserved", "published", "removed"] as const;
export type AdrState = (typeof ADR_STATES)[number];

export const MAX_ADR_NUMBER = 9999;

export const MAX_ADR_TITLE_LENGTH = 200;

export const MAX_ADR_SUPERSEDES = 64;

export const MAX_ADR_CONTENT_BYTES = 64 * 1024;

export interface AdrContentWarning {
  code: string;
  message: string;
}

const COMMIT_SHA = "'^[0-9a-f]{40}([0-9a-f]{24})?$'";

export const adrContent = pgTable(
  "adr_content",
  {
    id: id(),
    projectId: uuid()
      .notNull()
      .references(() => project.id, { onDelete: "restrict" }),
    contentSha256: text().notNull(),
    contentMd: text().notNull(),
    title: text().notNull(),
    status: text({ enum: ADR_STATUSES }).notNull(),
    date: date({ mode: "string" }).notNull(),
    supersedes: integer().array().notNull().default(sql`'{}'::integer[]`),
    warnings: jsonb().$type<AdrContentWarning[]>().notNull().default([]),
    createdAt: createdAt(),
  },
  (table) => [
    unique("adr_content_project_id_content_sha256_unique").on(table.projectId, table.contentSha256),
    check("adr_content_sha256_check", isSha256Hex("content_sha256")),
    check("adr_content_status_check", oneOf("status", ADR_STATUSES)),
    check("adr_content_title_check", sql.raw("title <> ''")),
    check(
      "adr_content_size_check",
      sql.raw(`octet_length(content_md) <= ${MAX_ADR_CONTENT_BYTES}`),
    ),
    check(
      "adr_content_supersedes_check",
      sql.raw(`0 < all (supersedes) and ${MAX_ADR_NUMBER} >= all (supersedes)`),
    ),
  ],
);

export const adr = pgTable(
  "adr",
  {
    id: id(),
    projectId: uuid()
      .notNull()
      .references(() => project.id, { onDelete: "restrict" }),
    number: integer().notNull(),
    state: text({ enum: ADR_STATES }).notNull(),
    slug: text().notNull(),
    path: text(),
    contentSha256: text(),
    commitSha: text(),
    syncedAt: timestamptz(),
    reservedTitle: text(),
    reservedSlug: text(),
    gitBranch: text(),
    reservedByKind: text({ enum: CREATOR_KINDS }),
    reservedByUserId: uuid().references(() => user.id, { onDelete: "restrict" }),
    reservedByKeyId: uuid(),
    reservedSessionId: uuid(),
    creationFingerprint: text(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    unique("adr_project_id_number_unique").on(table.projectId, table.number),
    unique("adr_id_project_id_unique").on(table.id, table.projectId),
    foreignKey({
      name: "adr_content_sha256_fk",
      columns: [table.projectId, table.contentSha256],
      foreignColumns: [adrContent.projectId, adrContent.contentSha256],
    }).onDelete("restrict"),
    foreignKey({
      name: "adr_reserved_session_fk",
      columns: [table.reservedSessionId, table.projectId],
      foreignColumns: [agentSession.id, agentSession.projectId],
    }).onDelete("restrict"),
    check("adr_number_check", sql.raw(`number between 1 and ${MAX_ADR_NUMBER}`)),
    check("adr_state_check", oneOf("state", ADR_STATES)),
    check("adr_slug_check", sql.raw("slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'")),
    check(
      "adr_copy_check",
      sql.raw(
        "(state = 'reserved' and path is null and content_sha256 is null and commit_sha is null and synced_at is null) or " +
          "(state in ('published', 'removed') and path is not null and content_sha256 is not null " +
          `and commit_sha ~ ${COMMIT_SHA} and synced_at is not null)`,
      ),
    ),
    check(
      "adr_reservation_check",
      sql.raw(
        "(reserved_by_kind is null and reserved_by_user_id is null and reserved_by_key_id is null " +
          "and reserved_title is null and reserved_slug is null and git_branch is null " +
          "and reserved_session_id is null and creation_fingerprint is null) or " +
          "(reserved_title is not null and reserved_slug is not null and creation_fingerprint is not null and (" +
          "(reserved_by_kind = 'user' and reserved_by_user_id is not null and reserved_by_key_id is null) or " +
          "(reserved_by_kind = 'project_key' and reserved_by_key_id is not null and reserved_by_user_id is null)))",
      ),
    ),
    check("adr_unreserved_check", sql.raw("reserved_by_kind is not null or state <> 'reserved'")),
    check(
      "adr_reserved_title_check",
      sql.raw(
        `reserved_title is null or char_length(reserved_title) between 1 and ${MAX_ADR_TITLE_LENGTH}`,
      ),
    ),
    check(
      "adr_creation_fingerprint_check",
      sql.raw("creation_fingerprint is null or creation_fingerprint ~ '^[0-9a-f]{64}$'"),
    ),
  ],
);

export type AdrContent = typeof adrContent.$inferSelect;
export type Adr = typeof adr.$inferSelect;
