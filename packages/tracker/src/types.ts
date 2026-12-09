import type { TrackerBlogStatus, TrackerIssueState, TrackerScanKind } from "@hivemind/db/schema";

export type ScanKind = TrackerScanKind;
export type BlogStatus = TrackerBlogStatus;
export type IssueState = TrackerIssueState;

export interface TrackerScanView {
  id: string;
  kind: ScanKind;
  completedAt: string;
  throughAt: string;
  throughSha: string | null;
  note: string | null;
}

export interface ChangelogEntryView {
  id: string;
  date: string;
  category: string;
  title: string;
  summary: string;
  prNumbers: number[];
  updatedAt: string;
}

export interface BlogIdeaView {
  id: string;
  title: string;
  pitch: string;
  notes: string | null;
  prNumbers: number[];
  status: BlogStatus;
  publishedAt: string | null;
  publishedUrl: string | null;
  sortOrder: number;
  updatedAt: string;
}

export interface BacklogStepView {
  id: string;
  key: string;
  label: string;
  prompt: string | null;
  sortOrder: number;
  completedAt: string | null;
  updatedAt: string;
}

export interface BacklogIssueView {
  id: string;
  issueNumber: number;
  title: string;
  note: string | null;
  state: IssueState;
  githubUpdatedAt: string | null;
  sortOrder: number;
  updatedAt: string;
  steps: BacklogStepView[];
}

export interface BacklogPhaseView {
  id: string;
  title: string;
  description: string | null;
  sortOrder: number;
  updatedAt: string;
  issues: BacklogIssueView[];
}

export interface NextStepView {
  phaseTitle: string;
  issueNumber: number;
  issueTitle: string;
  step: BacklogStepView;
}

export interface TrackerSnapshot {
  readAt: string;
  gitScan: TrackerScanView | null;
  backlogScan: TrackerScanView | null;
  changelog: ChangelogEntryView[];
  blogIdeas: BlogIdeaView[];
  backlog: BacklogPhaseView[];
  nextStep: NextStepView | null;
}
