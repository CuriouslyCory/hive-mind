import { foreignKey, index, pgTable, uuid } from "drizzle-orm/pg-core";
import { createdAt } from "../columns.ts";
import { apikey } from "./auth.ts";
import { project } from "./project.ts";

export const projectApiKey = pgTable(
  "project_api_key",
  {
    keyId: uuid().primaryKey(),
    projectId: uuid().notNull(),
    organizationId: uuid().notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    foreignKey({
      name: "project_api_key_key_fk",
      columns: [table.keyId, table.organizationId],
      foreignColumns: [apikey.id, apikey.referenceId],
    }).onDelete("cascade"),
    foreignKey({
      name: "project_api_key_project_fk",
      columns: [table.projectId, table.organizationId],
      foreignColumns: [project.id, project.organizationId],
    }).onDelete("restrict"),
    index("project_api_key_project_id_idx").on(table.projectId),
  ],
);

export type ProjectApiKey = typeof projectApiKey.$inferSelect;
