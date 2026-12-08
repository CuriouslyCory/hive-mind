import type { PlanProgress, PlanStatus, SessionStatus } from "@hivemind/db";
import type { Attribution, EventView, SessionLabel } from "./queries";

export const HOME_VIEWS = ["home", "plans", "sessions"] as const;
export type HomeView = (typeof HOME_VIEWS)[number];

export const HOME_RANGES = ["24h", "7d", "30d"] as const;
export type HomeRange = (typeof HOME_RANGES)[number];

export const SESSION_TABS = ["active", "ended", "overlap", "all"] as const;
export type SessionTab = (typeof SESSION_TABS)[number];

export const PLAN_TABS = ["all", "active", "paused", "done"] as const;
export type PlanTab = (typeof PLAN_TABS)[number];

export const MAX_HOME_QUERY_LENGTH = 100;

export interface HomeParams {
  projectId: string | null;
  q: string;
  view: HomeView;
  sessionTab: SessionTab;
  planTab: PlanTab;
  range: HomeRange;
}

export const HOME_TABLE_ROWS = 5;
export const LIST_TABLE_ROWS = 100;
export const HOME_PROJECT_LIMIT = 50;
export const HOME_EVENT_LIMIT = 7;
export const HOME_ATTENTION_LIMIT = 10;
export const HOME_OVERLAP_LIMIT = 5;
export const HOME_DECISION_LIMIT = 4;
export const HOME_HOT_PATH_LIMIT = 6;
export const HOME_AGENT_LIMIT = 10;
export const LEASE_ENDING_SECONDS = 120;
export const UNCLAIMED_PLAN_SECONDS = 24 * 60 * 60;
export const ACTIVE_GAP_SECONDS = 5 * 60;

export interface HomeProject {
  id: string;
  name: string;
  slug: string;
  organizationName: string;
  buzzingCount: number;
}

export type HomeSessionState = "buzzing" | "resting" | "ended";

export interface HomeSessionRow {
  id: string;
  projectId: string;
  projectName: string;
  intent: string;
  agent: string;
  owner: Attribution;
  machine: string | null;
  status: SessionStatus;
  state: HomeSessionState;
  gitBranch: string | null;
  focusPlanKey: string | null;
  lastHeartbeatAt: Date;
  endedAt: Date | null;
  overlapping: boolean;
}

export interface HomeSessionsSection {
  total: number;
  counts: Record<SessionTab, number>;
  tab: SessionTab;
  matching: number;
  rows: HomeSessionRow[];
}

export interface HomePlanRow {
  id: string;
  projectId: string;
  projectName: string;
  key: string;
  title: string;
  status: PlanStatus;
  progress: PlanProgress;
  createdBy: Attribution;
  updatedAt: Date;
}

export interface HomePlansSection {
  total: number;
  counts: Record<PlanTab, number>;
  tab: PlanTab;
  matching: number;
  rows: HomePlanRow[];
}

export interface HomeCounts {
  activePlans: number;
  buzzing: number;
  openTasks: number;
  tasksDone: number;
  blockedTasks: number;
  overlaps: number;
}

export interface HomeOverlap {
  projectId: string;
  projectName: string;
  path: string;
  session: SessionLabel | null;
  scope: string;
  otherSession: SessionLabel | null;
  otherScope: string;
  kind: "overlap" | "possible";
}

interface AttentionBase {
  projectId: string;
  projectName: string;
  planId: string;
  planKey: string;
}

export type AttentionItem =
  | (AttentionBase & {
      kind: "blocked_task";
      taskId: string;
      taskTitle: string;
      reason: string;
      blockedAt: Date | null;
    })
  | (AttentionBase & {
      kind: "lease_ending";
      taskId: string;
      taskTitle: string;
      holder: SessionLabel | null;
      leaseExpiresAt: Date;
    })
  | (AttentionBase & {
      kind: "claim_lapsed";
      taskId: string;
      taskTitle: string;
      holder: SessionLabel | null;
      lapsedAt: Date;
    })
  | (AttentionBase & {
      kind: "unclaimed_plan";
      planTitle: string;
      openTaskCount: number;
      idleSince: Date;
    })
  | (AttentionBase & {
      kind: "paused_plan";
      planTitle: string;
      openTaskCount: number;
      pausedAt: Date | null;
    });

export type AttentionKind = AttentionItem["kind"];

export const ATTENTION_LABELS: Record<AttentionKind, string> = {
  blocked_task: "Blocked Task",
  lease_ending: "Lease ending",
  claim_lapsed: "Claim lapsed",
  unclaimed_plan: "Unclaimed Plan",
  paused_plan: "Paused Plan",
};

export interface HomeEventView extends EventView {
  projectId: string;
  projectName: string;
  actorAgent: string | null;
}

export interface HomeStat {
  value: number | null;
  previous: number | null;
}

export interface HomeThroughputBucket {
  start: Date;
  tasksDone: number;
}

export interface HomeThroughput {
  range: HomeRange;
  unit: "hour" | "day";
  buckets: HomeThroughputBucket[];
  tasksDone: HomeStat;
  sessionsStarted: HomeStat;
  plansFinished: HomeStat;
  medianTaskMinutes: HomeStat;
}

export interface HomeAgentRow {
  agent: string;
  machines: string[];
  projectCount: number;
  sessions: number;
  tasksDone: number;
  activeMinutes: number;
  lastSeenAt: Date;
}

export interface HomeHotPath {
  projectId: string;
  projectName: string;
  path: string;
  touches: number;
  sessions: number;
  overlapping: boolean;
}

export interface HomeAnalytics {
  throughput: HomeThroughput;
  agents: HomeAgentRow[];
  hotPaths: HomeHotPath[];
}

export interface HomeDecision {
  id: string;
  projectId: string;
  projectName: string;
  planKey: string;
  text: string;
  actor: Attribution;
  actorAgent: string | null;
  at: Date;
}

export interface HomeDashboard {
  asOf: Date;
  viewer: { name: string };
  params: HomeParams;
  projects: {
    items: HomeProject[];
    total: number;
    buzzingTotal: number;
  };
  selected: HomeProject | null;
  counts: HomeCounts;
  overlaps: HomeOverlap[];
  attention: { items: AttentionItem[]; total: number };
  sessions: HomeSessionsSection;
  plans: HomePlansSection;
  events: HomeEventView[];
  analytics: HomeAnalytics;
  decisions: HomeDecision[];
}
