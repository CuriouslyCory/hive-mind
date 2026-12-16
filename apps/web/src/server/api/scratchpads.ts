import {
  type ActiveThreadsView,
  type Actor,
  BUILT_IN_SCRATCHPADS,
  type BuiltInScratchpadKey,
  type IssuesBacklogView,
  isBuiltInScratchpadKey,
  type PlanDecision,
  type ProjectKeyPermission,
  type ProjectPlanView,
  SCRATCHPAD_KEY_PATTERN,
  type Scratchpad,
  type ScratchpadNote,
  type ScratchpadRevisionEntry,
  type ScratchpadSummary,
  type ScratchpadView,
} from "@hivemind/contract";
import {
  type ActiveThreadsView as ActiveThreadsData,
  appendScratchpadNote as appendScratchpadNoteRecord,
  archiveScratchpad as archiveScratchpadRecord,
  type BoundedList,
  createScratchpad as createScratchpadRecord,
  type Db,
  getProjectBriefing as getProjectBriefingRecord,
  getScratchpad as getScratchpadRecord,
  listScratchpadNotes as listScratchpadNoteRecords,
  listScratchpads as listScratchpadRecords,
  listScratchpadRevisions as listScratchpadRevisionRecords,
  type Principal,
  type ProjectPlanRollup,
  pinScratchpad as pinScratchpadRecord,
  planKey,
  type ScratchpadNote as ScratchpadNoteRow,
  type ScratchpadRecord,
  type ScratchpadRevision as ScratchpadRevisionRow,
  type ScratchpadViewData,
  scratchpadKindOf,
  scratchpadSortKey,
  updateScratchpad as updateScratchpadRecord,
} from "@hivemind/db";
import { apiError } from "./authorize";
import { authorizeProject, type CoordinationFailure, coordinationError } from "./coordination-auth";
import {
  toEventDto,
  toPlanSummaryDto,
  toScopeDto,
  toSessionDto,
  toTaskDto,
} from "./coordination-dto";
import { api } from "./implementer";
import {
  decodeKeysetCursor,
  encodeKeysetCursor,
  INT4_POSITION,
  type PositionField,
  SAFE_INTEGER_POSITION,
  SEQ_POSITION,
} from "./keyset";
import { pageLimit } from "./pagination";
import type { ApiPrincipal } from "./principal";

const READ: readonly ProjectKeyPermission[] = ["scratchpad:read"];
const WRITE: readonly ProjectKeyPermission[] = ["scratchpad:write"];
const ACTIVE_THREADS_READ: readonly ProjectKeyPermission[] = [
  "scratchpad:read",
  "plan:read",
  "task:read",
  "session:read",
  "scope:read",
];
const PROJECT_PLAN_READ: readonly ProjectKeyPermission[] = [
  "scratchpad:read",
  "plan:read",
  "task:read",
  "event:read",
];
const BRIEFING_READ: readonly ProjectKeyPermission[] = [
  ...new Set([...ACTIVE_THREADS_READ, ...PROJECT_PLAN_READ]),
];

const KEY_POSITION: PositionField = {
  test: (part) => part.length <= 48 && SCRATCHPAD_KEY_PATTERN.test(part),
};

function actorOf(principal: Principal): Actor {
  return principal.kind === "user"
    ? { kind: "user", userId: principal.userId }
    : { kind: "project_key", keyId: principal.keyId };
}

export function toScratchpadSummaryDto(record: ScratchpadRecord): ScratchpadSummary {
  const builtIn = isBuiltInScratchpadKey(record.key)
    ? BUILT_IN_SCRATCHPADS[record.key as BuiltInScratchpadKey]
    : null;
  return {
    id: record.id,
    projectId: record.projectId,
    key: record.key,
    kind: record.kind,
    title: builtIn?.title ?? record.title,
    purpose: builtIn?.purpose ?? record.purpose,
    writable:
      (record.kind === "custom" || record.kind === "project_plan") && record.archivedAt === null,
    revision: record.revision,
    pinned: record.kind !== "custom" || record.pinnedPosition !== null,
    pinnedPosition: record.pinnedPosition,
    archivedAt: record.archivedAt?.toISOString() ?? null,
    createdBy: record.createdBy && actorOf(record.createdBy),
    updatedBy: record.updatedBy && actorOf(record.updatedBy),
    updatedSessionId: record.updatedSessionId,
    createdAt: record.createdAt?.toISOString() ?? null,
    updatedAt: record.updatedAt?.toISOString() ?? null,
  };
}

export function toScratchpadDto(record: ScratchpadRecord): Scratchpad {
  return {
    ...toScratchpadSummaryDto(record),
    body: record.body === "" ? null : record.body,
    links: record.links.map((link) => ({ ...link })),
  };
}

function boundedDto<T, U>(list: BoundedList<T>, map: (item: T) => U) {
  return { items: list.items.map(map), complete: list.complete };
}

export function toActiveThreadsDto(view: ActiveThreadsData): ActiveThreadsView {
  return {
    kind: "active_threads",
    asOf: view.asOf.toISOString(),
    threads: boundedDto(view.threads, (thread) => ({
      groupBy: thread.groupBy,
      groupId: thread.groupId,
      sessions: thread.sessions.map((entry) => ({
        session: toSessionDto(entry),
        claims: boundedDto(entry.claims, toTaskDto),
        declaredScopes: entry.declaredScopes.map(toScopeDto),
        touchedScopeCount: entry.touchedScopeCount,
      })),
    })),
    handoffs: boundedDto(view.handoffs, toSessionDto),
  };
}

export function toProjectPlanDto(view: ProjectPlanRollup): ProjectPlanView {
  const decisions: PlanDecision[] = [];
  for (const { event, planNumber } of view.decisions.items) {
    const projected = toEventDto(event);
    if (projected.type !== "plan.decision_recorded" || projected.planId === null) continue;
    decisions.push({
      eventId: projected.id,
      planId: projected.planId,
      planKey: planKey(planNumber),
      text: projected.payload.text,
      actor: projected.actor,
      actorSessionId: projected.actorSessionId,
      createdAt: projected.createdAt,
    });
  }
  return {
    kind: "project_plan",
    asOf: view.asOf.toISOString(),
    plans: boundedDto(view.plans, toPlanSummaryDto),
    blockers: boundedDto(view.blockers, toTaskDto),
    decisions: {
      items: decisions,
      complete: view.decisions.complete && decisions.length === view.decisions.items.length,
    },
  };
}

const ISSUES_BACKLOG_VIEW: IssuesBacklogView = { kind: "issues_backlog", available: false };

function toViewDto(view: ScratchpadViewData | null): ScratchpadView | null {
  if (view === null) return null;
  switch (view.kind) {
    case "active_threads":
      return toActiveThreadsDto(view);
    case "project_plan":
      return toProjectPlanDto(view);
    case "issues_backlog":
      return ISSUES_BACKLOG_VIEW;
  }
}

export function toScratchpadNoteDto(row: ScratchpadNoteRow): ScratchpadNote {
  return {
    id: row.id,
    projectId: row.projectId,
    scratchpadId: row.scratchpadId,
    seq: row.seq,
    text: row.text,
    links: row.links.map((link) => ({ ...link })),
    actor: noteActor(row),
    actorSessionId: row.actorSessionId,
    createdAt: row.createdAt.toISOString(),
  };
}

function noteActor(row: {
  actorKind: "user" | "project_key";
  actorUserId: string | null;
  actorKeyId: string | null;
}): Actor {
  if (row.actorKind === "user" && row.actorUserId) return { kind: "user", userId: row.actorUserId };
  if (row.actorKind === "project_key" && row.actorKeyId) {
    return { kind: "project_key", keyId: row.actorKeyId };
  }
  throw new Error("Scratchpad row has no actor.");
}

export function toScratchpadRevisionDto(row: ScratchpadRevisionRow): ScratchpadRevisionEntry {
  return {
    scratchpadId: row.scratchpadId,
    revision: row.revision,
    change: row.change,
    title: row.title,
    purpose: row.purpose,
    body: row.body === "" ? null : row.body,
    links: row.links.map((link) => ({ ...link })),
    actor: noteActor(row),
    actorSessionId: row.actorSessionId,
    createdAt: row.createdAt.toISOString(),
  };
}

export function scratchpadNotFound() {
  return apiError("NOT_FOUND", "Scratchpad not found.");
}

type ScratchpadFailure =
  | CoordinationFailure
  | { status: "scratchpad_not_found" }
  | { status: "link_not_found"; kind: "plan" | "task" | "session" }
  | { status: "read_only"; key: string }
  | { status: "archived"; key: string }
  | { status: "stale_revision"; key: string; current: number; expected: number }
  | { status: "limit"; message: string }
  | { status: "invalid"; message: string }
  | { status: "key_taken"; key: string };

const LINK_NAMES = { plan: "Plan", task: "Task", session: "Session" } as const;

export function scratchpadError(failure: ScratchpadFailure) {
  switch (failure.status) {
    case "scratchpad_not_found":
      return scratchpadNotFound();
    case "link_not_found":
      return apiError("NOT_FOUND", `Linked ${LINK_NAMES[failure.kind]} not found.`);
    case "read_only":
      return apiError(
        "BAD_REQUEST",
        `${failure.key} is a built-in scratchpad. Built-ins are always shown and cannot be pinned or archived; only project-plan takes edits and notes.`,
      );
    case "archived":
      return apiError(
        "CONFLICT",
        `Scratchpad ${failure.key} is archived and accepts no changes; its notes and revisions stay readable.`,
      );
    case "stale_revision":
      return apiError(
        "CONFLICT",
        `Scratchpad ${failure.key} is at revision ${failure.current}, not ${failure.expected}. ` +
          `Read it again (hivemind pad show ${failure.key}) and retry with expected revision ${failure.current}.`,
      );
    case "limit":
      return apiError("CONFLICT", failure.message);
    case "invalid":
      return apiError("BAD_REQUEST", failure.message);
    case "key_taken":
      return apiError(
        "CONFLICT",
        `The key ${failure.key} is already used in this Project, by a built-in or an archived scratchpad included.`,
      );
    default:
      return coordinationError(failure);
  }
}

function viewPermissions(projectId: string, padRef: string): readonly ProjectKeyPermission[] {
  switch (scratchpadKindOf(padRef, projectId)) {
    case "active_threads":
      return ACTIVE_THREADS_READ;
    case "project_plan":
      return PROJECT_PLAN_READ;
    default:
      return READ;
  }
}

async function authorizeWrite(db: Db, principal: ApiPrincipal, projectId: string) {
  return authorizeProject(db, principal, projectId, WRITE);
}

export const listScratchpads = api.projects.scratchpads.list.handler(
  async ({ input, context: { principal, db } }) => {
    await authorizeProject(db, principal, input.id, READ);
    const state = input.state ?? "open";
    const limit = pageLimit(input.limit);
    const scope = ["scratchpads", input.id, state];
    let afterOpen: readonly [number, number, string] | undefined;
    let afterArchivedKey: string | undefined;
    if (input.cursor && state === "open") {
      const [rank = "", order = "", key = ""] = decodeKeysetCursor(scope, input.cursor, [
        SAFE_INTEGER_POSITION,
        SAFE_INTEGER_POSITION,
        KEY_POSITION,
      ]);
      afterOpen = [Number(rank), Number(order), key];
    } else if (input.cursor) {
      afterArchivedKey = decodeKeysetCursor(scope, input.cursor, [KEY_POSITION])[0];
    }
    const page = await listScratchpadRecords(db, {
      projectId: input.id,
      state,
      limit,
      afterOpen,
      afterArchivedKey,
    });
    const last = page.items.at(-1);
    let nextCursor: string | null = null;
    if (page.hasMore && last) {
      nextCursor =
        state === "open"
          ? encodeKeysetCursor(scope, scratchpadSortKey(last).map(String))
          : encodeKeysetCursor(scope, [last.key]);
    }
    return { items: page.items.map(toScratchpadSummaryDto), nextCursor };
  },
);

export const createScratchpad = api.projects.scratchpads.create.handler(
  async ({ input, context: { principal, db } }) => {
    const access = await authorizeWrite(db, principal, input.id);
    const outcome = await createScratchpadRecord(db, {
      projectId: input.id,
      principal: access.principal,
      sessionId: input.sessionId,
      id: input.scratchpadId,
      key: input.key,
      title: input.title,
      purpose: input.purpose,
      body: input.body,
      links: input.links,
      pinned: input.pinned,
    });
    if (outcome.status !== "created" && outcome.status !== "replay") {
      throw scratchpadError(outcome);
    }
    return {
      scratchpad: toScratchpadDto(outcome.scratchpad),
      created: outcome.status === "created",
    };
  },
);

export const getScratchpad = api.projects.scratchpads.get.handler(
  async ({ input, context: { principal, db } }) => {
    await authorizeProject(db, principal, input.id, viewPermissions(input.id, input.padRef));
    const found = await getScratchpadRecord(db, input.id, input.padRef);
    if (!found) throw scratchpadNotFound();
    return { scratchpad: toScratchpadDto(found.scratchpad), view: toViewDto(found.view) };
  },
);

export const updateScratchpad = api.projects.scratchpads.update.handler(
  async ({ input, context: { principal, db } }) => {
    const access = await authorizeWrite(db, principal, input.id);
    const outcome = await updateScratchpadRecord(db, {
      projectId: input.id,
      principal: access.principal,
      sessionId: input.sessionId,
      ref: input.padRef,
      expectedRevision: input.expectedRevision,
      title: input.title,
      purpose: input.purpose,
      body: input.body,
      links: input.links,
    });
    if (outcome.status !== "ok") throw scratchpadError(outcome);
    return { scratchpad: toScratchpadDto(outcome.scratchpad), changed: outcome.changed };
  },
);

export const pinScratchpad = api.projects.scratchpads.pin.handler(
  async ({ input, context: { principal, db } }) => {
    const access = await authorizeWrite(db, principal, input.id);
    if (!input.pinned && input.position !== undefined) {
      throw apiError("BAD_REQUEST", "A position applies only when pinning.");
    }
    const outcome = await pinScratchpadRecord(db, {
      projectId: input.id,
      principal: access.principal,
      sessionId: input.sessionId,
      ref: input.padRef,
      pinned: input.pinned,
      position: input.position,
    });
    if (outcome.status !== "ok") throw scratchpadError(outcome);
    return { scratchpad: toScratchpadDto(outcome.scratchpad), changed: outcome.changed };
  },
);

export const archiveScratchpad = api.projects.scratchpads.archive.handler(
  async ({ input, context: { principal, db } }) => {
    const access = await authorizeWrite(db, principal, input.id);
    const outcome = await archiveScratchpadRecord(db, {
      projectId: input.id,
      principal: access.principal,
      sessionId: input.sessionId,
      ref: input.padRef,
      expectedRevision: input.expectedRevision,
    });
    if (outcome.status !== "ok") throw scratchpadError(outcome);
    return { scratchpad: toScratchpadDto(outcome.scratchpad), changed: outcome.changed };
  },
);

export const listScratchpadNotes = api.projects.scratchpads.notes.list.handler(
  async ({ input, context: { principal, db } }) => {
    await authorizeProject(db, principal, input.id, READ);
    const limit = pageLimit(input.limit);
    const scope = ["scratchpad-notes", input.id, input.padRef];
    const beforeSeq = input.cursor
      ? decodeKeysetCursor(scope, input.cursor, [SEQ_POSITION])[0]
      : undefined;
    const page = await listScratchpadNoteRecords(db, {
      projectId: input.id,
      ref: input.padRef,
      limit,
      beforeSeq,
    });
    if (!page) throw scratchpadNotFound();
    const last = page.items.at(-1);
    return {
      items: page.items.map(toScratchpadNoteDto),
      nextCursor: page.hasMore && last ? encodeKeysetCursor(scope, [last.seq]) : null,
    };
  },
);

export const appendScratchpadNote = api.projects.scratchpads.notes.append.handler(
  async ({ input, context: { principal, db } }) => {
    const access = await authorizeWrite(db, principal, input.id);
    const outcome = await appendScratchpadNoteRecord(db, {
      projectId: input.id,
      principal: access.principal,
      sessionId: input.sessionId,
      ref: input.padRef,
      noteId: input.noteId,
      text: input.text,
      links: input.links,
    });
    if (outcome.status !== "created" && outcome.status !== "replay") {
      throw scratchpadError(outcome);
    }
    return { note: toScratchpadNoteDto(outcome.note), created: outcome.status === "created" };
  },
);

export const listScratchpadRevisions = api.projects.scratchpads.revisions.handler(
  async ({ input, context: { principal, db } }) => {
    await authorizeProject(db, principal, input.id, READ);
    const limit = pageLimit(input.limit);
    const scope = ["scratchpad-revisions", input.id, input.padRef];
    const beforeRevision = input.cursor
      ? Number(decodeKeysetCursor(scope, input.cursor, [INT4_POSITION])[0])
      : undefined;
    const page = await listScratchpadRevisionRecords(db, {
      projectId: input.id,
      ref: input.padRef,
      limit,
      beforeRevision,
    });
    if (!page) throw scratchpadNotFound();
    const last = page.items.at(-1);
    return {
      items: page.items.map(toScratchpadRevisionDto),
      nextCursor: page.hasMore && last ? encodeKeysetCursor(scope, [String(last.revision)]) : null,
    };
  },
);

export const getProjectBriefing = api.projects.briefing.handler(
  async ({ input, context: { principal, db } }) => {
    await authorizeProject(db, principal, input.id, BRIEFING_READ);
    const briefing = await getProjectBriefingRecord(db, input.id);
    return {
      projectId: input.id,
      asOf: briefing.asOf.toISOString(),
      projectPlan: {
        scratchpad: toScratchpadDto(briefing.projectPlan.scratchpad),
        view: toProjectPlanDto(briefing.projectPlan.view),
      },
      activeThreads: {
        scratchpad: toScratchpadDto(briefing.activeThreads.scratchpad),
        view: toActiveThreadsDto(briefing.activeThreads.view),
      },
      issuesBacklog: {
        scratchpad: toScratchpadDto(briefing.issuesBacklog.scratchpad),
        view: ISSUES_BACKLOG_VIEW,
      },
      pinned: boundedDto(briefing.pinned, toScratchpadDto),
    };
  },
);
