import { MAX_STATUS_SECTION_ITEMS } from "@hivemind/contract";
import {
  type BacklogView,
  type CoordinationContext,
  type Db,
  effectiveSessionStatusSql,
  type FeedSnapshotContext,
  planKey,
  type Recommendations,
  readBacklog,
  readProjectPlanRollup,
  readProjectStatus,
  readRecommendations,
  readScratchpadNotes,
  readScratchpadRevisions,
  readScratchpads,
  resolveScratchpad,
  type ScratchpadRecord,
  type SessionState,
  type SessionStatus,
  sessionState,
  type TaskStatus,
  type Transaction,
} from "@hivemind/db";
import { agentSession, scope, task } from "@hivemind/db/schema";
import { and, asc, desc, eq, inArray, type SQL, sql } from "drizzle-orm";
import { encodeKeysetCursor, INT4_POSITION, SEQ_POSITION } from "../api/keyset";
import { projectEvent } from "../event-projection";
import {
  type Attribution,
  type Attributions,
  type DashboardPage,
  type DashboardSection,
  decodePosition,
  loadAttributions,
  loadSessionLabels,
  loadTaskRefs,
  type OverlapView,
  type PlanSummary,
  type ProjectHeader,
  type ProjectPageBase,
  pageBase,
  principalAttribution,
  principalIds,
  readableProject,
  type ScopeView,
  type SessionLabel,
  type SessionSummary,
  summarizeSessions,
  type TaskRef,
  toOverlapView,
  toPlanSummary,
  toScopeView,
} from "./queries";
import { type DashboardSnapshot, runDashboardSnapshot } from "./snapshot";

export const THREAD_LIMIT = 20;
export const HANDOFF_LIMIT = 10;
export const CLAIMS_PER_THREAD = 5;
export const NOTE_PAGE_SIZE = 20;
export const REVISION_PAGE_SIZE = 10;
export const PAD_LIST_LIMIT = 100;
export const RECOMMENDATION_LIMIT = 3;

export type ThreadState = "live" | "idle" | "stale" | "terminal";

export function threadState(status: SessionStatus): ThreadState {
  switch (status) {
    case "active":
      return "live";
    case "idle":
      return "idle";
    case "stale":
      return "stale";
    default:
      return "terminal";
  }
}

export interface ClaimView {
  task: TaskRef & { status: TaskStatus };
  leaseExpiresAt: Date;
  usable: boolean;
}

export interface IssueRef {
  ref: string;
  entryTitle: string;
  source: { repository: string; number: number; url: string; state: "open" | "closed" } | null;
}

export interface ThreadView extends SessionSummary {
  state: ThreadState;
  claims: DashboardSection<ClaimView>;
  declaredScopes: ScopeView[];
  touchedScopeCount: number;
  issues: IssueRef[];
  overlapCount: number;
  overlapCountComplete: boolean;
}

export interface HandoffView extends SessionSummary {
  summary: string | null;
  issues: IssueRef[];
}

export interface ActiveThreadsPage extends ProjectPageBase {
  threads: DashboardSection<ThreadView>;
  overlaps: DashboardSection<OverlapView>;
  handoffs: DashboardSection<HandoffView>;
}

export interface BacklogPage extends ProjectPageBase {
  backlog: BacklogView;
  recommendations: Recommendations;
  sessions: Record<string, SessionLabel>;
  resolvers: Record<string, string | null>;
  briefs: Record<string, string>;
}

export interface ScratchpadLinkView {
  kind: "plan" | "task" | "session" | "url";
  label: string;
  planKey: string | null;
  sessionId: string | null;
  url: string | null;
}

export interface ScratchpadDetailView {
  id: string;
  key: string;
  kind: ScratchpadRecord["kind"];
  title: string;
  purpose: string | null;
  body: string;
  links: ScratchpadLinkView[];
  revision: number;
  pinnedPosition: number | null;
  archivedAt: Date | null;
  createdBy: Attribution | null;
  createdAt: Date | null;
  updatedBy: Attribution | null;
  updatedSessionId: string | null;
  updatedAt: Date | null;
}

export interface NoteView {
  id: string;
  seq: string;
  text: string;
  links: ScratchpadLinkView[];
  actor: Attribution;
  actorSessionId: string | null;
  createdAt: Date;
}

export interface RevisionView {
  revision: number;
  change: string;
  title: string;
  purpose: string | null;
  body: string;
  actor: Attribution;
  actorSessionId: string | null;
  createdAt: Date;
}

export interface DecisionView {
  eventId: string;
  planKey: string;
  text: string;
  actor: Attribution;
  createdAt: Date;
}

export interface BlockerView {
  task: TaskRef;
  reason: string | null;
  blockedAt: Date | null;
}

export interface ScratchpadPageData extends ProjectPageBase {
  scratchpad: ScratchpadDetailView;
  notes: DashboardPage<NoteView>;
  revisions: DashboardPage<RevisionView>;
}

export interface ProjectPlanPage extends ScratchpadPageData {
  plans: DashboardSection<PlanSummary>;
  blockers: DashboardSection<BlockerView>;
  decisions: DashboardSection<DecisionView>;
  backlogRevision: number;
  dependencies: DashboardSection<{ ref: string; requires: string[]; waiting: string | null }>;
}

export interface ScratchpadSummaryView {
  id: string;
  key: string;
  title: string;
  purpose: string | null;
  revision: number;
  pinnedPosition: number | null;
  archivedAt: Date | null;
  updatedBy: Attribution | null;
  updatedAt: Date | null;
}

export interface ScratchpadListPage extends ProjectPageBase {
  open: DashboardSection<ScratchpadSummaryView>;
  archived: DashboardSection<ScratchpadSummaryView> & { nextCursor: string | null };
}

type SessionRow = typeof agentSession.$inferSelect;

function issueIndex(view: BacklogView): Map<string, IssueRef> {
  const index = new Map<string, IssueRef>();
  for (const phase of view.phases) {
    for (const entry of phase.entries) {
      for (const step of entry.steps) {
        index.set(step.taskId, {
          ref: `${entry.key}/${step.key}`,
          entryTitle: entry.title,
          source: entry.source && {
            repository: entry.source.repository,
            number: entry.source.number,
            url: entry.source.url,
            state: entry.source.state,
          },
        });
      }
    }
  }
  return index;
}

function issuesFor(index: Map<string, IssueRef>, taskIds: Iterable<string | null>): IssueRef[] {
  const found = new Map<string, IssueRef>();
  for (const id of taskIds) {
    const issue = id ? index.get(id) : undefined;
    if (issue) found.set(issue.ref, issue);
  }
  return [...found.values()];
}

async function sessionRows(
  { tx, now }: CoordinationContext,
  projectId: string,
  statuses: SessionStatus[],
  order: SQL,
  limit: number,
): Promise<SessionRow[]> {
  return tx
    .select()
    .from(agentSession)
    .where(
      and(
        eq(agentSession.projectId, projectId),
        inArray(effectiveSessionStatusSql(now), statuses) as SQL,
      ),
    )
    .orderBy(order, desc(agentSession.id))
    .limit(limit + 1);
}

async function claimsBySession(
  context: CoordinationContext,
  projectId: string,
  sessions: readonly SessionState[],
): Promise<Map<string, DashboardSection<ClaimView>>> {
  const ids = sessions.map((session) => session.id);
  const result = new Map<string, DashboardSection<ClaimView>>();
  if (ids.length === 0) return result;
  const rows = await context.tx
    .select({
      id: task.id,
      status: task.status,
      sessionId: task.claimedBySessionId,
      leaseExpiresAt: task.leaseExpiresAt,
      claimedAt: task.claimedAt,
    })
    .from(task)
    .where(and(eq(task.projectId, projectId), inArray(task.claimedBySessionId, ids)))
    .orderBy(asc(task.claimedAt), asc(task.id));
  const refs = await loadTaskRefs(
    context.tx,
    projectId,
    rows.map((row) => row.id),
  );
  const live = new Map(
    sessions.map((session) => [
      session.id,
      session.effectiveStatus === "active" || session.effectiveStatus === "idle",
    ]),
  );
  for (const row of rows) {
    const ref = refs.get(row.id);
    if (!row.sessionId || !row.leaseExpiresAt || !ref) continue;
    const section = result.get(row.sessionId) ?? { items: [], complete: true };
    if (section.items.length >= CLAIMS_PER_THREAD) {
      section.complete = false;
    } else {
      section.items.push({
        task: { ...ref, status: row.status },
        leaseExpiresAt: row.leaseExpiresAt,
        usable: row.leaseExpiresAt > context.now && (live.get(row.sessionId) ?? false),
      });
    }
    result.set(row.sessionId, section);
  }
  return result;
}

export async function loadActiveThreads(
  db: Db,
  userId: string,
  projectId: string,
): Promise<DashboardSnapshot<ActiveThreadsPage | null>> {
  return runDashboardSnapshot(db, async (context) => {
    const header = await readableProject(context, userId, projectId);
    if (!header) return null;
    const threadRows = await sessionRows(
      context,
      projectId,
      ["active", "idle", "stale"],
      desc(agentSession.lastHeartbeatAt),
      THREAD_LIMIT,
    );
    const handoffRows = await sessionRows(
      context,
      projectId,
      ["ended", "abandoned"],
      desc(sql`coalesce(${agentSession.endedAt}, ${agentSession.lastHeartbeatAt})`),
      HANDOFF_LIMIT,
    );
    const threadStates = threadRows
      .slice(0, THREAD_LIMIT)
      .map((row) => sessionState(row, context.now));
    const handoffStates = handoffRows
      .slice(0, HANDOFF_LIMIT)
      .map((row) => sessionState(row, context.now));

    const [threadSummaries, handoffSummaries] = [
      await summarizeSessions(context, projectId, threadStates),
      await summarizeSessions(context, projectId, handoffStates),
    ];
    const claims = await claimsBySession(context, projectId, threadStates);
    const scopes = await scopesBySession(context.tx, threadStates);
    const backlog = await readBacklog(context, projectId);
    const issues = issueIndex(backlog);

    const status = await readProjectStatus(context, {
      projectId,
      sectionLimit: MAX_STATUS_SECTION_ITEMS,
    });
    if (status.status !== "ok") throw new Error("The status read needs no Session.");
    const overlapItems = status.overlaps.items;
    const labels = await loadSessionLabels(
      context,
      projectId,
      overlapItems.flatMap((item) => [item.sessionId, item.otherSessionId]),
    );

    const threads = threadSummaries.map((summary, index): ThreadView => {
      const state = threadStates[index] as SessionState;
      const sessionClaims = claims.get(summary.id) ?? { items: [], complete: true };
      const sessionScopes = scopes.get(summary.id);
      return {
        ...summary,
        state: threadState(summary.status),
        claims: sessionClaims,
        declaredScopes: sessionScopes?.declared ?? [],
        touchedScopeCount: sessionScopes?.touched ?? 0,
        issues: issuesFor(issues, [
          state.attachedTaskId,
          ...sessionClaims.items.map((claim) => claim.task.id),
        ]),
        overlapCount: overlapItems.filter(
          (item) => item.sessionId === summary.id || item.otherSessionId === summary.id,
        ).length,
        overlapCountComplete: status.overlaps.complete,
      };
    });

    return {
      ...pageBase(header, context),
      threads: { items: threads, complete: threadRows.length <= THREAD_LIMIT },
      overlaps: {
        items: overlapItems.map((item) => toOverlapView(item, labels)),
        complete: status.overlaps.complete,
      },
      handoffs: {
        items: handoffSummaries.map((summary, index) => {
          const state = handoffStates[index] as SessionState;
          return {
            ...summary,
            summary: state.summary,
            issues: issuesFor(issues, [state.attachedTaskId]),
          };
        }),
        complete: handoffRows.length <= HANDOFF_LIMIT,
      },
    };
  });
}

async function scopesBySession(
  tx: Transaction,
  sessions: readonly SessionState[],
): Promise<Map<string, { declared: ScopeView[]; touched: number }>> {
  const ids = sessions.map((session) => session.id);
  const result = new Map<string, { declared: ScopeView[]; touched: number }>();
  if (ids.length === 0) return result;
  const declared = await tx
    .select()
    .from(scope)
    .where(and(inArray(scope.sessionId, ids), eq(scope.source, "declared")))
    .orderBy(asc(scope.createdAt), asc(scope.id));
  const touched = await tx
    .select({ sessionId: scope.sessionId, count: sql<number>`count(*)::int` })
    .from(scope)
    .where(and(inArray(scope.sessionId, ids), eq(scope.source, "touched")))
    .groupBy(scope.sessionId);
  for (const id of ids) result.set(id, { declared: [], touched: 0 });
  for (const row of declared) result.get(row.sessionId)?.declared.push(toScopeView(row));
  for (const row of touched) {
    const entry = result.get(row.sessionId);
    if (entry) entry.touched = row.count;
  }
  return result;
}

export function stepBrief(input: {
  ref: string;
  entryTitle: string;
  rationale: string;
  brief: string;
  finish: string;
  scopes?: readonly string[];
  requires?: readonly string[];
  gate?: { kind: string; reason: string };
  source: { url: string } | null;
}): string {
  const lines = [`Backlog step ${input.ref}: ${input.entryTitle}`];
  if (input.source) lines.push(`Issue: ${input.source.url}`);
  lines.push("", "Why:", input.rationale, "", "Brief:", input.brief, "", "Finish:", input.finish);
  if (input.scopes?.length) lines.push("", `Expected Scopes: ${input.scopes.join(" ")}`);
  if (input.requires?.length) lines.push(`Requires: ${input.requires.join(", ")}`);
  if (input.gate) lines.push(`Gate (${input.gate.kind}): ${input.gate.reason}`);
  lines.push("", `Pick up: hivemind backlog pickup ${input.ref}`);
  return lines.join("\n");
}

export async function loadBacklogPage(
  db: Db,
  userId: string,
  projectId: string,
): Promise<DashboardSnapshot<BacklogPage | null>> {
  return runDashboardSnapshot(db, async (context) => {
    const header = await readableProject(context, userId, projectId);
    if (!header) return null;
    const backlog = await readBacklog(context, projectId);
    const recommendations = await readRecommendations(context, projectId, RECOMMENDATION_LIMIT);
    const sessionIds: string[] = [];
    const userIds: string[] = [];
    const briefs: Record<string, string> = {};
    for (const phase of backlog.phases) {
      for (const entry of phase.entries) {
        for (const step of entry.steps) {
          if (step.claim) sessionIds.push(step.claim.sessionId);
          if (step.recovery) sessionIds.push(step.recovery.sessionId);
          if (step.resolution) userIds.push(step.resolution.userId);
          const ref = `${entry.key}/${step.key}`;
          briefs[ref] = stepBrief({
            ref,
            entryTitle: entry.title,
            rationale: entry.rationale,
            brief: step.brief,
            finish: step.finish,
            scopes: step.scopes,
            requires: step.requires,
            gate: step.gate,
            source: entry.source,
          });
        }
      }
    }
    const labels = await loadSessionLabels(context, projectId, sessionIds);
    const names = await loadAttributions(context.tx, projectId, { userIds, keyIds: [] });
    const resolvers: Record<string, string | null> = {};
    for (const id of new Set(userIds)) {
      const attribution = names.user(id);
      resolvers[id] = attribution.kind === "user" ? attribution.name : null;
    }
    return {
      ...pageBase(header, context),
      backlog,
      recommendations,
      sessions: Object.fromEntries(labels),
      resolvers,
      briefs,
    };
  });
}

async function linkViews(
  tx: Transaction,
  projectId: string,
  links: readonly ScratchpadRecord["links"][number][],
): Promise<ScratchpadLinkView[]> {
  const tasks = await loadTaskRefs(
    tx,
    projectId,
    links.map((link) => (link.kind === "task" ? link.taskId : null)),
  );
  return links.map((link): ScratchpadLinkView => {
    if (link.kind === "plan") {
      return {
        kind: "plan",
        label: link.planKey,
        planKey: link.planKey,
        sessionId: null,
        url: null,
      };
    }
    if (link.kind === "task") {
      const ref = tasks.get(link.taskId);
      return {
        kind: "task",
        label: ref ? `${ref.planKey} Task ${ref.position}: ${ref.title}` : "Task",
        planKey: ref?.planKey ?? null,
        sessionId: null,
        url: null,
      };
    }
    if (link.kind === "session") {
      return {
        kind: "session",
        label: `Session ${link.sessionId.slice(0, 8)}`,
        planKey: null,
        sessionId: link.sessionId,
        url: null,
      };
    }
    return { kind: "url", label: link.url, planKey: null, sessionId: null, url: link.url };
  });
}

function actorAttribution(
  row: { actorKind: "user" | "project_key"; actorUserId: string | null; actorKeyId: string | null },
  names: Attributions,
): Attribution {
  if (row.actorKind === "user" && row.actorUserId) return names.user(row.actorUserId);
  if (row.actorKind === "project_key" && row.actorKeyId) return names.key(row.actorKeyId);
  return { kind: "system" };
}

export interface ScratchpadCursors {
  notes?: string;
  revisions?: string;
}

async function scratchpadPage(
  context: FeedSnapshotContext,
  header: ProjectHeader,
  record: ScratchpadRecord,
  cursors: ScratchpadCursors,
): Promise<ScratchpadPageData> {
  const { tx } = context;
  const projectId = header.id;
  const notesScope = ["dashboard.notes", projectId, record.id];
  const notesPosition = decodePosition(notesScope, cursors.notes, [SEQ_POSITION]);
  const notes = (await readScratchpadNotes(tx, {
    projectId,
    ref: record.id,
    limit: NOTE_PAGE_SIZE,
    beforeSeq: notesPosition?.[0],
  })) ?? { items: [], hasMore: false };
  const revisionsScope = ["dashboard.revisions", projectId, record.id];
  const revisionsPosition = decodePosition(revisionsScope, cursors.revisions, [INT4_POSITION]);
  const revisions = (await readScratchpadRevisions(tx, {
    projectId,
    ref: record.id,
    limit: REVISION_PAGE_SIZE,
    beforeRevision: revisionsPosition ? Number(revisionsPosition[0]) : undefined,
  })) ?? { items: [], hasMore: false };

  const actorRows = [...notes.items, ...revisions.items];
  const recordIds = principalIds([record.createdBy, record.updatedBy]);
  const names = await loadAttributions(tx, projectId, {
    userIds: [...recordIds.userIds, ...actorRows.map((row) => row.actorUserId)],
    keyIds: [...recordIds.keyIds, ...actorRows.map((row) => row.actorKeyId)],
  });
  const lastNote = notes.items.at(-1);
  const lastRevision = revisions.items.at(-1);
  return {
    ...pageBase(header, context),
    scratchpad: {
      id: record.id,
      key: record.key,
      kind: record.kind,
      title: record.title,
      purpose: record.purpose,
      body: record.body,
      links: await linkViews(tx, projectId, record.links),
      revision: record.revision,
      pinnedPosition: record.pinnedPosition,
      archivedAt: record.archivedAt,
      createdBy: record.createdBy && principalAttribution(record.createdBy, names),
      createdAt: record.createdAt,
      updatedBy: record.updatedBy && principalAttribution(record.updatedBy, names),
      updatedSessionId: record.updatedSessionId,
      updatedAt: record.updatedAt,
    },
    notes: {
      items: await Promise.all(
        notes.items.map(async (row) => ({
          id: row.id,
          seq: String(row.seq),
          text: row.text,
          links: await linkViews(tx, projectId, row.links),
          actor: actorAttribution(row, names),
          actorSessionId: row.actorSessionId,
          createdAt: row.createdAt,
        })),
      ),
      nextCursor:
        notes.hasMore && lastNote ? encodeKeysetCursor(notesScope, [String(lastNote.seq)]) : null,
    },
    revisions: {
      items: revisions.items.map((row) => ({
        revision: row.revision,
        change: row.change,
        title: row.title,
        purpose: row.purpose,
        body: row.body,
        actor: actorAttribution(row, names),
        actorSessionId: row.actorSessionId,
        createdAt: row.createdAt,
      })),
      nextCursor:
        revisions.hasMore && lastRevision
          ? encodeKeysetCursor(revisionsScope, [String(lastRevision.revision)])
          : null,
    },
  };
}

export async function loadProjectPlan(
  db: Db,
  userId: string,
  projectId: string,
  cursors: ScratchpadCursors = {},
): Promise<DashboardSnapshot<ProjectPlanPage | null>> {
  return runDashboardSnapshot(db, async (context) => {
    const header = await readableProject(context, userId, projectId);
    if (!header) return null;
    const resolved = await resolveScratchpad(context.tx, projectId, "project-plan");
    if (!resolved) return null;
    const page = await scratchpadPage(context, header, resolved.record, cursors);
    const rollup = await readProjectPlanRollup(context, projectId);
    const blockerRefs = await loadTaskRefs(
      context.tx,
      projectId,
      rollup.blockers.items.map((view) => view.task.id),
    );
    const decisionEvents = rollup.decisions.items.map(({ event, planNumber }) => ({
      event: projectEvent(event),
      row: event,
      planNumber,
    }));
    const names = await loadAttributions(context.tx, projectId, {
      userIds: decisionEvents.map(({ row }) => row.actorUserId),
      keyIds: decisionEvents.map(({ row }) => row.actorKeyId),
    });
    const decisions: DecisionView[] = [];
    for (const { event, row, planNumber } of decisionEvents) {
      if (event.type !== "plan.decision_recorded") continue;
      decisions.push({
        eventId: event.id,
        planKey: planKey(planNumber),
        text: event.payload.text,
        actor: actorAttribution(
          {
            actorKind: row.actorKind === "project_key" ? "project_key" : "user",
            actorUserId: row.actorUserId,
            actorKeyId: row.actorKeyId,
          },
          names,
        ),
        createdAt: row.effectiveAt,
      });
    }
    const backlog = await readBacklog(context, projectId);
    const dependencies: { ref: string; requires: string[]; waiting: string | null }[] = [];
    for (const phase of backlog.phases) {
      for (const entry of phase.entries) {
        for (const step of entry.steps) {
          if (!step.requires?.length || step.status === "done") continue;
          dependencies.push({
            ref: `${entry.key}/${step.key}`,
            requires: step.requires.map((ref) => (ref.includes("/") ? ref : `${entry.key}/${ref}`)),
            waiting: step.waiting,
          });
        }
      }
    }
    return {
      ...page,
      plans: {
        items: rollup.plans.items.map(toPlanSummary),
        complete: rollup.plans.complete,
      },
      blockers: {
        items: rollup.blockers.items.flatMap((view) => {
          const ref = blockerRefs.get(view.task.id);
          return ref
            ? [{ task: ref, reason: view.task.blockReason, blockedAt: view.task.blockedAt }]
            : [];
        }),
        complete: rollup.blockers.complete,
      },
      decisions: { items: decisions, complete: rollup.decisions.complete },
      backlogRevision: backlog.revision,
      dependencies: { items: dependencies.slice(0, 40), complete: dependencies.length <= 40 },
    };
  });
}

export async function loadScratchpad(
  db: Db,
  userId: string,
  projectId: string,
  padKey: string,
  cursors: ScratchpadCursors = {},
): Promise<DashboardSnapshot<ScratchpadPageData | null>> {
  return runDashboardSnapshot(db, async (context) => {
    const header = await readableProject(context, userId, projectId);
    if (!header) return null;
    const resolved = await resolveScratchpad(context.tx, projectId, padKey);
    if (resolved?.kind !== "custom") return null;
    return scratchpadPage(context, header, resolved.record, cursors);
  });
}

export async function loadScratchpadList(
  db: Db,
  userId: string,
  projectId: string,
  cursors: { archived?: string | undefined } = {},
): Promise<DashboardSnapshot<ScratchpadListPage | null>> {
  return runDashboardSnapshot(db, async (context) => {
    const header = await readableProject(context, userId, projectId);
    if (!header) return null;
    const open = await readScratchpads(context.tx, {
      projectId,
      state: "open",
      limit: PAD_LIST_LIMIT + 3,
    });
    const archived = await readScratchpads(context.tx, {
      projectId,
      state: "archived",
      limit: PAD_LIST_LIMIT,
      ...(cursors.archived === undefined ? {} : { afterArchivedKey: cursors.archived }),
    });
    const custom = open.items.filter((record) => record.kind === "custom");
    const all = [...custom, ...archived.items];
    const ids = principalIds(all.map((record) => record.updatedBy));
    const names = await loadAttributions(context.tx, projectId, ids);
    const summary = (record: ScratchpadRecord): ScratchpadSummaryView => ({
      id: record.id,
      key: record.key,
      title: record.title,
      purpose: record.purpose,
      revision: record.revision,
      pinnedPosition: record.pinnedPosition,
      archivedAt: record.archivedAt,
      updatedBy: record.updatedBy && principalAttribution(record.updatedBy, names),
      updatedAt: record.updatedAt,
    });
    return {
      ...pageBase(header, context),
      open: { items: custom.map(summary), complete: !open.hasMore },
      archived: {
        items: archived.items.map(summary),
        complete: !archived.hasMore,
        nextCursor: archived.hasMore ? (archived.items.at(-1)?.key ?? null) : null,
      },
    };
  });
}
