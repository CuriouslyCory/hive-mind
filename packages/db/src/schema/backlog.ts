import { integer, jsonb, pgTable, text, unique, uuid } from "drizzle-orm/pg-core";
import { event } from "./event.ts";
import { project } from "./project.ts";

export type IssueSource = {
  repository: string;
  number: number;
  state: "open" | "closed";
  checkedAt: string;
};

export type StepSpec = {
  key: string;
  brief: string;
  finish: string;
  scopes?: string[];
  requires?: string[];
  gate?: { kind: "decision" | "verification"; reason: string };
};

export type BacklogStep = StepSpec & {
  taskId: string;
  evidence: string[];
  resolution: { userId: string; at: string; url: string; revision: number } | null;
};

export type BacklogEntry = {
  key: string;
  title: string;
  rationale: string;
  source: (IssueSource & { url: string }) | null;
  planId: string;
  planKey: string;
  steps: BacklogStep[];
};

export type Backlog = {
  templates: { key: string; steps: StepSpec[] }[];
  phases: { key: string; title: string; entries: BacklogEntry[] }[];
};

export const backlogRevision = pgTable(
  "backlog_revision",
  {
    projectId: uuid()
      .notNull()
      .references(() => project.id, { onDelete: "restrict" }),
    revision: integer().notNull(),
    eventId: uuid()
      .primaryKey()
      .notNull()
      .references(() => event.id, { onDelete: "restrict" }),
    fingerprint: text().notNull(),
    snapshot: jsonb().$type<Backlog>().notNull(),
  },
  (table) => [unique("backlog_project_revision_unique").on(table.projectId, table.revision)],
);
