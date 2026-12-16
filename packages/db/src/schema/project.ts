import { sql } from "drizzle-orm";
import { check, index, integer, jsonb, pgTable, text, unique, uuid } from "drizzle-orm/pg-core";
import { createdAt, id, timestamptz, updatedAt } from "../columns.ts";
import { organization, user } from "./auth.ts";

const ADR_SYNCED_BY_KINDS = ["user", "project_key"] as const;

export const project = pgTable(
  "project",
  {
    id: id(),
    organizationId: uuid()
      .notNull()
      .references(() => organization.id, { onDelete: "restrict" }),
    slug: text().notNull(),
    name: text().notNull(),
    repoUrl: text(),
    nextPlanNumber: integer().notNull().default(1),
    coordinationSweptAt: timestamptz(),
    nextAdrNumber: integer().notNull().default(1),
    adrSyncedCommitSha: text(),
    adrSyncedAt: timestamptz(),
    adrSyncedByKind: text({ enum: ADR_SYNCED_BY_KINDS }),
    adrSyncedByUserId: uuid().references(() => user.id, { onDelete: "restrict" }),
    adrSyncedByKeyId: uuid(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    unique("project_organization_id_slug_unique").on(table.organizationId, table.slug),
    unique("project_id_organization_id_unique").on(table.id, table.organizationId),
    index("project_coordination_swept_at_idx").on(
      table.coordinationSweptAt.asc().nullsFirst(),
      table.id,
    ),
    check("project_next_adr_number_check", sql.raw("next_adr_number >= 1")),
    check(
      "project_adr_synced_check",
      sql.raw(
        "(adr_synced_commit_sha is null and adr_synced_at is null and adr_synced_by_kind is null " +
          "and adr_synced_by_user_id is null and adr_synced_by_key_id is null) or " +
          "(adr_synced_commit_sha ~ '^[0-9a-f]{40}([0-9a-f]{24})?$' and adr_synced_at is not null and (" +
          "(adr_synced_by_kind = 'user' and adr_synced_by_user_id is not null and adr_synced_by_key_id is null) or " +
          "(adr_synced_by_kind = 'project_key' and adr_synced_by_key_id is not null and adr_synced_by_user_id is null)))",
      ),
    ),
  ],
);

export type Project = typeof project.$inferSelect;

export interface GithubCollaborator {
  id: string;
  login: string;
}

export const projectAccess = pgTable("project_access_policy", {
  projectId: uuid()
    .primaryKey()
    .references(() => project.id, { onDelete: "cascade" }),
  revision: uuid().defaultRandom().notNull(),
  ownerId: uuid()
    .notNull()
    .references(() => user.id, { onDelete: "restrict" }),
  repositoryId: text(),
  selected: jsonb().$type<GithubCollaborator[]>(),
  grantedIds: text().array().notNull(),
  checkedAt: timestamptz().notNull(),
  expiresAt: timestamptz().notNull(),
});
