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

export type GithubBinding = {
  repository: string;
  repositoryId: string;
  fields: ("dependencies" | "labels" | "pulls")[];
};
export type GithubPolicy = { phase: string; order: number[]; labels: string[]; template?: string };
export type GithubObservation = {
  issueId: string;
  updatedAt: string;
  contentHash: string;
  labels: string[];
  blockedBy: number[];
  externalBlocker: boolean;
  pulls: { number: number; state: "open" | "closed" | "merged" }[];
};
export type GithubIssue = GithubObservation & {
  number: number;
  title: string;
  state: IssueSource["state"];
};
export type GithubFailure =
  | "rate-limited"
  | "inaccessible"
  | "incomplete"
  | "provider-unavailable"
  | "reconciliation-failed"
  | "identity-mismatch"
  | "interrupted";
export type GithubSync = GithubBinding & {
  enabled: boolean;
  policy: GithubPolicy;
  cursor: string | null;
  lastSuccess: string | null;
  lease: { id: string; expiresAt: string; owner: string } | null;
  error: GithubFailure | null;
  changes: { key: string; reason: string }[];
};

export type BacklogEntry = {
  github?: GithubObservation & {
    pinned: boolean;
    review: "match" | "scope" | null;
    priority: string;
  };
  key: string;
  title: string;
  rationale: string;
  source: (IssueSource & { url: string }) | null;
  planId: string;
  planKey: string;
  steps: BacklogStep[];
};

export type Backlog = {
  github?: GithubSync;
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
