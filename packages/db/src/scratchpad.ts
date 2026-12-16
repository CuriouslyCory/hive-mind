import { createHash } from "node:crypto";
import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  notInArray,
  type SQL,
  sql,
} from "drizzle-orm";
import { type BacklogView, readBacklog } from "./backlog-read.ts";
import {
  type CoordinationContext,
  type Transaction,
  withAuthorizedCoordinationLock,
  withCoordinationRead,
} from "./coordination.ts";
import { createOnce } from "./creation.ts";
import { insertEvent, type ScratchpadUpdateField } from "./event.ts";
import { creationFingerprint, sha256Hex } from "./fingerprint.ts";
import type { Db } from "./index.ts";
import { claimedBy, effectiveSessionStatusSql, sessionState } from "./lifecycle.ts";
import { liveSessionCondition } from "./liveness.ts";
import {
  actorOf,
  assertStorableText,
  type CreationFailure,
  checkActorSession,
  Outcome,
  type PlanView,
  type PlanWriter,
  planKey,
  planNumbers,
  progressOf,
  resolvePlan,
  returningOutcome,
  type SessionEnded,
  type SessionForbidden,
  type SessionNotFound,
  selectTaskViews,
  type TaskView,
  toTaskView,
} from "./plan.ts";
import { creatorColumns, type Principal } from "./principal.ts";
import { backlogRevision } from "./schema/backlog.ts";
import { agentSession, plan, task } from "./schema/coordination.ts";
import { type Event, event } from "./schema/event.ts";
import { type Scope, scope } from "./schema/scope.ts";
import {
  type Scratchpad,
  type ScratchpadNote,
  type ScratchpadRevision,
  type StoredScratchpadLink,
  scratchpad,
  scratchpadNote,
  scratchpadRevision,
} from "./schema/scratchpad.ts";
import type { SessionView } from "./status.ts";
export const ACTIVE_THREADS_KEY = "active-threads";
export const PROJECT_PLAN_KEY = "project-plan";
export const ISSUES_BACKLOG_KEY = "issues-backlog";

export const BUILT_IN_SCRATCHPAD_KEYS = [
  ACTIVE_THREADS_KEY,
  PROJECT_PLAN_KEY,
  ISSUES_BACKLOG_KEY,
] as const;

export type BuiltInScratchpadKey = (typeof BUILT_IN_SCRATCHPAD_KEYS)[number];

export type ScratchpadKind = "active_threads" | "project_plan" | "issues_backlog" | "custom";

const BUILT_IN_KINDS: { readonly [K in BuiltInScratchpadKey]: Exclude<ScratchpadKind, "custom"> } =
  {
    [ACTIVE_THREADS_KEY]: "active_threads",
    [PROJECT_PLAN_KEY]: "project_plan",
    [ISSUES_BACKLOG_KEY]: "issues_backlog",
  };

const PROJECT_PLAN_TITLE = "Project plan";

export const MAX_OPEN_SCRATCHPADS = 100;
export const MAX_PINNED_SCRATCHPADS = 10;
export const MAX_SCRATCHPAD_REVISION = 2_147_483_647;
export const MAX_ACTIVE_THREADS = 20;
export const MAX_THREAD_CLAIMS = 5;
export const MAX_HANDOFFS = 10;
export const MAX_PROJECT_PLAN_ITEMS = 20;
export const MAX_PROJECT_PLAN_DECISIONS = 10;
export const MAX_DECLARED_SCOPES_SHOWN = 32;

const SCRATCHPAD_ID_NAMESPACE = "8f6a2b4e-0d3c-4e71-9a5b-2c1d7e9f3a60";

function uuidV5(namespace: string, name: string): string {
  const bytes = createHash("sha1")
    .update(Buffer.from(namespace.replaceAll("-", ""), "hex"))
    .update(name, "utf8")
    .digest()
    .subarray(0, 16);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x50;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function builtInScratchpadId(projectId: string, key: BuiltInScratchpadKey): string {
  return uuidV5(SCRATCHPAD_ID_NAMESPACE, `${projectId.toLowerCase()}/${key}`);
}

export function isBuiltInScratchpadKey(key: string): key is BuiltInScratchpadKey {
  return (BUILT_IN_SCRATCHPAD_KEYS as readonly string[]).includes(key);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VERSION_5_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-5/i;

export const BUILT_IN_ID_RESERVED_MESSAGE =
  "A custom scratchpad id must not be a version 5 UUID: built-in scratchpads use those.";

export interface ScratchpadRecord {
  id: string;
  projectId: string;
  key: string;
  kind: ScratchpadKind;
  title: string;
  purpose: string | null;
  body: string;
  links: StoredScratchpadLink[];
  revision: number;
  pinnedPosition: number | null;
  archivedAt: Date | null;
  createdBy: Principal | null;
  updatedBy: Principal | null;
  updatedSessionId: string | null;
  createdAt: Date | null;
  updatedAt: Date | null;
}

function principalOf(
  kind: "user" | "project_key",
  userId: string | null,
  keyId: string | null,
): Principal {
  if (kind === "user" && userId) return { kind: "user", userId };
  if (kind === "project_key" && keyId) return { kind: "project_key", keyId };
  throw new Error("Scratchpad row has no principal.");
}

export function actorPrincipal(row: {
  actorKind: "user" | "project_key";
  actorUserId: string | null;
  actorKeyId: string | null;
}): Principal {
  return principalOf(row.actorKind, row.actorUserId, row.actorKeyId);
}

function recordOfRow(row: Scratchpad): ScratchpadRecord {
  return {
    id: row.id,
    projectId: row.projectId,
    key: row.key,
    kind: row.kind,
    title: row.title,
    purpose: row.purpose,
    body: row.body,
    links: row.links,
    revision: row.revision,
    pinnedPosition: row.pinnedPosition,
    archivedAt: row.archivedAt,
    createdBy: principalOf(row.createdByKind, row.createdByUserId, row.createdByKeyId),
    updatedBy: principalOf(row.updatedByKind, row.updatedByUserId, row.updatedByKeyId),
    updatedSessionId: row.updatedSessionId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function virtualRecord(projectId: string, key: BuiltInScratchpadKey): ScratchpadRecord {
  return {
    id: builtInScratchpadId(projectId, key),
    projectId,
    key,
    kind: BUILT_IN_KINDS[key],
    title: key === PROJECT_PLAN_KEY ? PROJECT_PLAN_TITLE : key,
    purpose: null,
    body: "",
    links: [],
    revision: 0,
    pinnedPosition: null,
    archivedAt: null,
    createdBy: null,
    updatedBy: null,
    updatedSessionId: null,
    createdAt: null,
    updatedAt: null,
  };
}

type ResolvedScratchpad =
  | { kind: "active_threads" | "issues_backlog"; record: ScratchpadRecord; row: undefined }
  | { kind: "project_plan"; record: ScratchpadRecord; row: Scratchpad | undefined }
  | { kind: "custom"; record: ScratchpadRecord; row: Scratchpad };

async function findRow(
  tx: Db | Transaction,
  projectId: string,
  condition: SQL,
): Promise<Scratchpad | undefined> {
  const [row] = await tx
    .select()
    .from(scratchpad)
    .where(and(eq(scratchpad.projectId, projectId), condition))
    .limit(1);
  return row;
}

async function resolveBuiltIn(
  tx: Db | Transaction,
  projectId: string,
  key: BuiltInScratchpadKey,
): Promise<ResolvedScratchpad> {
  const kind = BUILT_IN_KINDS[key];
  if (kind !== "project_plan") {
    return { kind, record: virtualRecord(projectId, key), row: undefined };
  }
  const row = await findRow(tx, projectId, eq(scratchpad.key, key));
  return {
    kind,
    record: row ? recordOfRow(row) : virtualRecord(projectId, key),
    row,
  };
}

export async function resolveScratchpad(
  tx: Db | Transaction,
  projectId: string,
  ref: string,
): Promise<ResolvedScratchpad | undefined> {
  let key: string | undefined;
  if (UUID.test(ref)) {
    const id = ref.toLowerCase();
    key = BUILT_IN_SCRATCHPAD_KEYS.find(
      (candidate) => builtInScratchpadId(projectId, candidate) === id,
    );
    if (key === undefined) {
      const row = await findRow(tx, projectId, eq(scratchpad.id, id));
      if (row?.kind !== "custom") return undefined;
      return { kind: "custom", record: recordOfRow(row), row };
    }
  } else key = ref;
  if (isBuiltInScratchpadKey(key)) return resolveBuiltIn(tx, projectId, key);
  const row = await findRow(tx, projectId, eq(scratchpad.key, key));
  if (row?.kind !== "custom") return undefined;
  return { kind: "custom", record: recordOfRow(row), row };
}

export type ScratchpadLinkInput =
  | { kind: "plan"; planRef: string }
  | { kind: "task"; taskId: string }
  | { kind: "session"; sessionId: string }
  | { kind: "url"; url: string };

export type ScratchpadNotFound = { status: "scratchpad_not_found" };
export type LinkNotFound = { status: "link_not_found"; kind: "plan" | "task" | "session" };
export type ScratchpadReadOnly = { status: "read_only"; key: string };
export type ScratchpadArchived = { status: "archived"; key: string };
export type StaleRevision = {
  status: "stale_revision";
  key: string;
  current: number;
  expected: number;
};
export type ScratchpadLimit = { status: "limit"; message: string };
export type ScratchpadInvalid = { status: "invalid"; message: string };
export type ScratchpadKeyTaken = { status: "key_taken"; key: string };

type SessionFailure = SessionNotFound | SessionForbidden | SessionEnded;

async function resolveLinks(
  tx: Transaction,
  projectId: string,
  inputs: readonly ScratchpadLinkInput[],
): Promise<StoredScratchpadLink[] | LinkNotFound> {
  const links: StoredScratchpadLink[] = [];
  const seen = new Set<string>();
  for (const input of inputs) {
    let link: StoredScratchpadLink;
    if (input.kind === "plan") {
      const row = await resolvePlan(tx, projectId, input.planRef);
      if (!row) return { status: "link_not_found", kind: "plan" };
      link = { kind: "plan", planId: row.id, planKey: planKey(row.number) };
    } else if (input.kind === "task") {
      const [row] = await tx
        .select({ id: task.id, planId: task.planId })
        .from(task)
        .where(and(eq(task.projectId, projectId), eq(task.id, input.taskId.toLowerCase())))
        .limit(1);
      if (!row) return { status: "link_not_found", kind: "task" };
      link = { kind: "task", taskId: row.id, planId: row.planId };
    } else if (input.kind === "session") {
      const [row] = await tx
        .select({ id: agentSession.id })
        .from(agentSession)
        .where(
          and(
            eq(agentSession.projectId, projectId),
            eq(agentSession.id, input.sessionId.toLowerCase()),
          ),
        )
        .limit(1);
      if (!row) return { status: "link_not_found", kind: "session" };
      link = { kind: "session", sessionId: row.id };
    } else link = { kind: "url", url: input.url };
    const identity = JSON.stringify(link);
    if (seen.has(identity)) continue;
    seen.add(identity);
    links.push(link);
  }
  return links;
}

function actorColumnsOf(writer: PlanWriter) {
  const principal = writer.principal;
  return {
    actorKind: principal.kind,
    actorUserId: principal.kind === "user" ? principal.userId : null,
    actorKeyId: principal.kind === "project_key" ? principal.keyId : null,
    actorSessionId: writer.sessionId ?? null,
  };
}

function updaterColumnsOf(writer: PlanWriter) {
  const principal = writer.principal;
  return {
    updatedByKind: principal.kind,
    updatedByUserId: principal.kind === "user" ? principal.userId : null,
    updatedByKeyId: principal.kind === "project_key" ? principal.keyId : null,
    updatedSessionId: writer.sessionId ?? null,
  };
}

async function recordRevision(
  tx: Transaction,
  writer: PlanWriter,
  row: Scratchpad,
  change: "created" | "edited" | "archived",
  now: Date,
): Promise<void> {
  await tx.insert(scratchpadRevision).values({
    projectId: row.projectId,
    scratchpadId: row.id,
    revision: row.revision,
    change,
    title: row.title,
    purpose: row.purpose,
    body: row.body,
    links: row.links,
    ...actorColumnsOf(writer),
    createdAt: now,
  });
}

async function pinnedRows(tx: Transaction, projectId: string): Promise<Scratchpad[]> {
  return tx
    .select()
    .from(scratchpad)
    .where(and(eq(scratchpad.projectId, projectId), isNotNull(scratchpad.pinnedPosition)))
    .orderBy(asc(scratchpad.pinnedPosition), asc(scratchpad.key));
}

async function renumberPinned(
  tx: Transaction,
  ordered: readonly Scratchpad[],
  now: Date,
): Promise<void> {
  for (const [index, row] of ordered.entries()) {
    const position = index + 1;
    if (row.pinnedPosition === position) continue;
    await tx
      .update(scratchpad)
      .set({ pinnedPosition: position, updatedAt: now })
      .where(eq(scratchpad.id, row.id));
  }
}

export type ScratchpadWriter = PlanWriter;

export type CreateScratchpadOutcome =
  | { status: "created"; scratchpad: ScratchpadRecord }
  | { status: "replay"; scratchpad: ScratchpadRecord }
  | CreationFailure
  | ScratchpadKeyTaken
  | ScratchpadLimit
  | ScratchpadInvalid
  | LinkNotFound
  | SessionFailure;

export async function createScratchpad(
  db: Db,
  input: ScratchpadWriter & {
    id: string;
    key: string;
    title: string;
    purpose?: string | null;
    body?: string | null;
    links?: readonly ScratchpadLinkInput[];
    pinned?: boolean;
  },
): Promise<CreateScratchpadOutcome> {
  if (isBuiltInScratchpadKey(input.key)) return { status: "key_taken", key: input.key };
  if (VERSION_5_UUID.test(input.id)) {
    return { status: "invalid", message: BUILT_IN_ID_RESERVED_MESSAGE };
  }
  const purpose = input.purpose ?? null;
  const body = input.body ?? "";
  const linkInputs = input.links ?? [];
  const pinned = input.pinned ?? false;
  assertStorableText({ title: input.title, purpose, body });
  const fingerprint = creationFingerprint({
    key: input.key,
    title: input.title,
    purpose,
    body,
    links: linkInputs.map((link) => ({ ...link })),
    pinned,
    sessionId: input.sessionId ?? null,
  });
  return returningOutcome(() =>
    withAuthorizedCoordinationLock(db, input, async ({ tx, now }) => {
      const foreign = await checkActorSession(tx, input, now, { open: false });
      if (foreign) return foreign;
      const outcome = await createOnce(
        tx,
        {
          kind: "scratchpad",
          projectId: input.projectId,
          id: input.id,
          principal: input.principal,
          fingerprint,
        },
        async (sp) => {
          const ended = await checkActorSession(sp, input, now, { open: true });
          if (ended) throw new Outcome(ended);
          const taken = await findRow(sp, input.projectId, eq(scratchpad.key, input.key));
          if (taken) throw new Outcome({ status: "key_taken", key: input.key } as const);
          const [open] = await sp
            .select({ count: sql<number>`count(*)::int` })
            .from(scratchpad)
            .where(
              and(
                eq(scratchpad.projectId, input.projectId),
                eq(scratchpad.kind, "custom"),
                isNull(scratchpad.archivedAt),
              ),
            );
          if ((open?.count ?? 0) >= MAX_OPEN_SCRATCHPADS) {
            throw new Outcome({
              status: "limit",
              message: `The Project already has ${MAX_OPEN_SCRATCHPADS} open scratchpads; archive one first.`,
            } as const);
          }
          const links = await resolveLinks(sp, input.projectId, linkInputs);
          if (!Array.isArray(links)) throw new Outcome(links);
          let pinnedPosition: number | null = null;
          if (pinned) {
            const current = await pinnedRows(sp, input.projectId);
            if (current.length >= MAX_PINNED_SCRATCHPADS) {
              throw new Outcome({
                status: "limit",
                message: `At most ${MAX_PINNED_SCRATCHPADS} scratchpads can be pinned; unpin one first.`,
              } as const);
            }
            pinnedPosition = current.length + 1;
          }
          const [row] = await sp
            .insert(scratchpad)
            .values({
              id: input.id,
              projectId: input.projectId,
              key: input.key,
              kind: "custom",
              title: input.title,
              purpose,
              body,
              links,
              revision: 1,
              pinnedPosition,
              ...creatorColumns(input.principal),
              ...updaterColumnsOf(input),
              creationFingerprint: fingerprint,
              createdAt: now,
              updatedAt: now,
            })
            .returning();
          if (!row) throw new Error("scratchpad insert returned no row");
          await recordRevision(sp, input, row, "created", now);
          await insertEvent(sp, {
            projectId: input.projectId,
            type: "scratchpad.created",
            payload: { scratchpadId: row.id, key: row.key, title: row.title, pinnedPosition },
            actor: actorOf(input),
            now,
          });
          return row;
        },
      );
      if (outcome.status === "conflict") return { status: "conflict" } as const;
      if (outcome.status === "not_found") return { status: "id_not_found" } as const;
      return { status: outcome.status, scratchpad: recordOfRow(outcome.row) };
    }),
  );
}

type WritableResolution =
  | { kind: "project_plan"; record: ScratchpadRecord; row: Scratchpad | undefined }
  | { kind: "custom"; record: ScratchpadRecord; row: Scratchpad };

function writable(
  resolved: ResolvedScratchpad,
): WritableResolution | ScratchpadReadOnly | ScratchpadArchived {
  if (resolved.kind === "active_threads" || resolved.kind === "issues_backlog") {
    return { status: "read_only", key: resolved.record.key };
  }
  if (resolved.record.archivedAt !== null) {
    return { status: "archived", key: resolved.record.key };
  }
  return resolved.kind === "custom"
    ? resolved
    : { kind: "project_plan", record: resolved.record, row: resolved.row };
}

async function materializeProjectPlan(
  tx: Transaction,
  writer: ScratchpadWriter,
  values: {
    title: string;
    purpose: string | null;
    body: string;
    links: StoredScratchpadLink[];
    revision: number;
  },
  now: Date,
): Promise<Scratchpad> {
  const [row] = await tx
    .insert(scratchpad)
    .values({
      id: builtInScratchpadId(writer.projectId, PROJECT_PLAN_KEY),
      projectId: writer.projectId,
      key: PROJECT_PLAN_KEY,
      kind: "project_plan",
      ...values,
      ...creatorColumns(writer.principal),
      ...updaterColumnsOf(writer),
      creationFingerprint: sha256Hex(PROJECT_PLAN_KEY),
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  if (!row) throw new Error("scratchpad insert returned no row");
  return row;
}

export type UpdateScratchpadOutcome =
  | { status: "ok"; scratchpad: ScratchpadRecord; changed: boolean }
  | ScratchpadNotFound
  | ScratchpadReadOnly
  | ScratchpadArchived
  | StaleRevision
  | ScratchpadInvalid
  | LinkNotFound
  | SessionFailure;

function staleRevision(record: ScratchpadRecord, expected: number): StaleRevision {
  return { status: "stale_revision", key: record.key, current: record.revision, expected };
}

export async function updateScratchpad(
  db: Db,
  input: ScratchpadWriter & {
    ref: string;
    expectedRevision: number;
    title?: string;
    purpose?: string | null;
    body?: string | null;
    links?: readonly ScratchpadLinkInput[];
  },
): Promise<UpdateScratchpadOutcome> {
  assertStorableText({ title: input.title, purpose: input.purpose, body: input.body });
  return withAuthorizedCoordinationLock(db, input, async ({ tx, now }) => {
    const resolved = await resolveScratchpad(tx, input.projectId, input.ref);
    if (!resolved) return { status: "scratchpad_not_found" } as const;
    const target = writable(resolved);
    if ("status" in target) return target;
    const session = await checkActorSession(tx, input, now, { open: true });
    if (session) return session;
    if (
      target.kind === "project_plan" &&
      (input.title !== undefined || input.purpose !== undefined)
    ) {
      return {
        status: "invalid",
        message: "The Project plan's title and purpose are fixed; change its body or links.",
      } as const;
    }
    const current = target.record;
    if (current.revision !== input.expectedRevision) {
      return staleRevision(current, input.expectedRevision);
    }
    if (current.revision >= MAX_SCRATCHPAD_REVISION) {
      return {
        status: "invalid",
        message: "The scratchpad has reached its last revision.",
      } as const;
    }

    const fields: ScratchpadUpdateField[] = [];
    const next = {
      title: current.title,
      purpose: current.purpose,
      body: current.body,
      links: current.links,
    };
    if (input.title !== undefined && input.title !== current.title) {
      next.title = input.title;
      fields.push("title");
    }
    if (input.purpose !== undefined && input.purpose !== current.purpose) {
      next.purpose = input.purpose;
      fields.push("purpose");
    }
    if (input.body !== undefined && (input.body ?? "") !== current.body) {
      next.body = input.body ?? "";
      fields.push("body");
    }
    if (input.links !== undefined) {
      const links = await resolveLinks(tx, input.projectId, input.links);
      if (!Array.isArray(links)) return links;
      if (JSON.stringify(links) !== JSON.stringify(current.links)) {
        next.links = links;
        fields.push("links");
      }
    }
    if (fields.length === 0) return { status: "ok", scratchpad: current, changed: false } as const;

    const revision = current.revision + 1;
    let row: Scratchpad;
    if (target.row === undefined) {
      row = await materializeProjectPlan(tx, input, { ...next, revision }, now);
    } else {
      const [updated] = await tx
        .update(scratchpad)
        .set({ ...next, revision, ...updaterColumnsOf(input), updatedAt: now })
        .where(eq(scratchpad.id, target.row.id))
        .returning();
      if (!updated) throw new Error("scratchpad update returned no row");
      row = updated;
    }
    await recordRevision(tx, input, row, "edited", now);
    await insertEvent(tx, {
      projectId: input.projectId,
      type: "scratchpad.updated",
      payload: { scratchpadId: row.id, key: row.key, revision, fields },
      actor: actorOf(input),
      now,
    });
    return { status: "ok", scratchpad: recordOfRow(row), changed: true } as const;
  });
}

export type PinScratchpadOutcome =
  | { status: "ok"; scratchpad: ScratchpadRecord; changed: boolean }
  | ScratchpadNotFound
  | ScratchpadReadOnly
  | ScratchpadArchived
  | ScratchpadLimit
  | SessionFailure;

export async function pinScratchpad(
  db: Db,
  input: ScratchpadWriter & { ref: string; pinned: boolean; position?: number },
): Promise<PinScratchpadOutcome> {
  return withAuthorizedCoordinationLock(db, input, async ({ tx, now }) => {
    const resolved = await resolveScratchpad(tx, input.projectId, input.ref);
    if (!resolved) return { status: "scratchpad_not_found" } as const;
    if (resolved.kind !== "custom")
      return { status: "read_only", key: resolved.record.key } as const;
    if (resolved.row.archivedAt !== null) {
      return { status: "archived", key: resolved.row.key } as const;
    }
    const session = await checkActorSession(tx, input, now, { open: true });
    if (session) return session;
    const pad = resolved.row;
    const current = await pinnedRows(tx, input.projectId);
    const others = current.filter((row) => row.id !== pad.id);
    let ordered: Scratchpad[] = others;
    if (input.pinned) {
      if (others.length >= MAX_PINNED_SCRATCHPADS) {
        return {
          status: "limit",
          message: `At most ${MAX_PINNED_SCRATCHPADS} scratchpads can be pinned; unpin one first.`,
        } as const;
      }
      const fallback = pad.pinnedPosition ?? others.length + 1;
      const index = Math.min(input.position ?? fallback, others.length + 1) - 1;
      ordered = [...others.slice(0, index), pad, ...others.slice(index)];
    }
    const from = pad.pinnedPosition;
    const to = input.pinned ? ordered.indexOf(pad) + 1 : null;
    const unchanged =
      from === to && ordered.every((row, index) => row.pinnedPosition === index + 1);
    if (unchanged) return { status: "ok", scratchpad: recordOfRow(pad), changed: false } as const;

    if (!input.pinned) {
      await tx
        .update(scratchpad)
        .set({ pinnedPosition: null, updatedAt: now })
        .where(eq(scratchpad.id, pad.id));
    }
    await renumberPinned(tx, ordered, now);
    const [row] = await tx.select().from(scratchpad).where(eq(scratchpad.id, pad.id)).limit(1);
    if (!row) throw new Error("scratchpad read returned no row");
    if (from !== to) {
      await insertEvent(tx, {
        projectId: input.projectId,
        type: "scratchpad.pin_changed",
        payload: { scratchpadId: row.id, key: row.key, from, to },
        actor: actorOf(input),
        now,
      });
    }
    return { status: "ok", scratchpad: recordOfRow(row), changed: true } as const;
  });
}

export type ArchiveScratchpadOutcome =
  | { status: "ok"; scratchpad: ScratchpadRecord; changed: boolean }
  | ScratchpadNotFound
  | ScratchpadReadOnly
  | StaleRevision
  | SessionFailure;

export async function archiveScratchpad(
  db: Db,
  input: ScratchpadWriter & { ref: string; expectedRevision: number },
): Promise<ArchiveScratchpadOutcome> {
  return withAuthorizedCoordinationLock(db, input, async ({ tx, now }) => {
    const resolved = await resolveScratchpad(tx, input.projectId, input.ref);
    if (!resolved) return { status: "scratchpad_not_found" } as const;
    if (resolved.kind !== "custom")
      return { status: "read_only", key: resolved.record.key } as const;
    const session = await checkActorSession(tx, input, now, { open: true });
    if (session) return session;
    const pad = resolved.row;
    if (pad.revision !== input.expectedRevision) {
      return staleRevision(resolved.record, input.expectedRevision);
    }
    if (pad.archivedAt !== null) {
      return { status: "ok", scratchpad: resolved.record, changed: false } as const;
    }
    const revision = pad.revision + 1;
    const [row] = await tx
      .update(scratchpad)
      .set({
        archivedAt: now,
        pinnedPosition: null,
        revision,
        ...updaterColumnsOf(input),
        updatedAt: now,
      })
      .where(eq(scratchpad.id, pad.id))
      .returning();
    if (!row) throw new Error("scratchpad update returned no row");
    if (pad.pinnedPosition !== null) {
      await renumberPinned(tx, await pinnedRows(tx, input.projectId), now);
    }
    await recordRevision(tx, input, row, "archived", now);
    await insertEvent(tx, {
      projectId: input.projectId,
      type: "scratchpad.archived",
      payload: { scratchpadId: row.id, key: row.key, revision },
      actor: actorOf(input),
      now,
    });
    return { status: "ok", scratchpad: recordOfRow(row), changed: true } as const;
  });
}

export type AppendScratchpadNoteOutcome =
  | { status: "created"; note: ScratchpadNote }
  | { status: "replay"; note: ScratchpadNote }
  | CreationFailure
  | ScratchpadNotFound
  | ScratchpadReadOnly
  | ScratchpadArchived
  | LinkNotFound
  | SessionFailure;

export async function appendScratchpadNote(
  db: Db,
  input: ScratchpadWriter & {
    ref: string;
    noteId: string;
    text: string;
    links?: readonly ScratchpadLinkInput[];
  },
): Promise<AppendScratchpadNoteOutcome> {
  assertStorableText({ text: input.text });
  const linkInputs = input.links ?? [];
  return returningOutcome(() =>
    withAuthorizedCoordinationLock(db, input, async ({ tx, now }) => {
      const resolved = await resolveScratchpad(tx, input.projectId, input.ref);
      if (!resolved) return { status: "scratchpad_not_found" } as const;
      if (resolved.kind === "active_threads" || resolved.kind === "issues_backlog") {
        return { status: "read_only", key: resolved.record.key } as const;
      }
      const foreign = await checkActorSession(tx, input, now, { open: false });
      if (foreign) return foreign;
      const fingerprint = creationFingerprint({
        scratchpadId: resolved.record.id,
        text: input.text,
        links: linkInputs.map((link) => ({ ...link })),
        sessionId: input.sessionId ?? null,
      });
      const outcome = await createOnce(
        tx,
        {
          kind: "scratchpad_note",
          projectId: input.projectId,
          id: input.noteId,
          principal: input.principal,
          fingerprint,
        },
        async (sp) => {
          if (resolved.record.archivedAt !== null) {
            throw new Outcome({ status: "archived", key: resolved.record.key } as const);
          }
          const ended = await checkActorSession(sp, input, now, { open: true });
          if (ended) throw new Outcome(ended);
          const links = await resolveLinks(sp, input.projectId, linkInputs);
          if (!Array.isArray(links)) throw new Outcome(links);
          const pad =
            resolved.row ??
            (await materializeProjectPlan(
              sp,
              input,
              { title: PROJECT_PLAN_TITLE, purpose: null, body: "", links: [], revision: 0 },
              now,
            ));
          const [note] = await sp
            .insert(scratchpadNote)
            .values({
              id: input.noteId,
              projectId: input.projectId,
              scratchpadId: pad.id,
              text: input.text,
              links,
              ...actorColumnsOf(input),
              creationFingerprint: fingerprint,
              createdAt: now,
            })
            .returning();
          if (!note) throw new Error("scratchpad_note insert returned no row");
          await insertEvent(sp, {
            projectId: input.projectId,
            type: "scratchpad.note_appended",
            payload: { scratchpadId: pad.id, key: pad.key, noteId: note.id },
            actor: actorOf(input),
            now,
          });
          return note;
        },
      );
      if (outcome.status === "conflict") return { status: "conflict" } as const;
      if (outcome.status === "not_found") return { status: "id_not_found" } as const;
      return { status: outcome.status, note: outcome.row };
    }),
  );
}

export type ScratchpadSortKey = readonly [rank: number, order: number, key: string];

export function scratchpadSortKey(record: ScratchpadRecord): ScratchpadSortKey {
  if (record.kind !== "custom") {
    return [
      0,
      BUILT_IN_SCRATCHPAD_KEYS.indexOf(record.key as BuiltInScratchpadKey) + 1,
      record.key,
    ];
  }
  if (record.pinnedPosition !== null) return [1, record.pinnedPosition, record.key];
  return [2, 0, record.key];
}

function compareSortKeys(a: ScratchpadSortKey, b: ScratchpadSortKey): number {
  return a[0] - b[0] || a[1] - b[1] || (a[2] < b[2] ? -1 : a[2] > b[2] ? 1 : 0);
}

export interface ListScratchpadsInput {
  projectId: string;
  state: "open" | "archived";
  limit: number;
  afterOpen?: ScratchpadSortKey;
  afterArchivedKey?: string;
}

export async function listScratchpads(
  db: Db,
  input: ListScratchpadsInput,
): Promise<{ items: ScratchpadRecord[]; hasMore: boolean }> {
  return withCoordinationRead(db, ({ tx }) => readScratchpads(tx, input));
}

export async function readScratchpads(
  tx: Db | Transaction,
  input: ListScratchpadsInput,
): Promise<{ items: ScratchpadRecord[]; hasMore: boolean }> {
  if (input.state === "archived") {
    const conditions: SQL[] = [
      eq(scratchpad.projectId, input.projectId),
      isNotNull(scratchpad.archivedAt),
    ];
    if (input.afterArchivedKey !== undefined) {
      conditions.push(sql`${scratchpad.key} collate "C" > ${input.afterArchivedKey}`);
    }
    const rows = await tx
      .select()
      .from(scratchpad)
      .where(and(...conditions))
      .orderBy(sql`${scratchpad.key} collate "C"`)
      .limit(input.limit + 1);
    return {
      items: rows.slice(0, input.limit).map(recordOfRow),
      hasMore: rows.length > input.limit,
    };
  }
  const rows = await tx
    .select()
    .from(scratchpad)
    .where(and(eq(scratchpad.projectId, input.projectId), isNull(scratchpad.archivedAt)));
  const projectPlan = rows.find((row) => row.kind === "project_plan");
  const [latest] = await tx
    .select({ revision: backlogRevision.revision })
    .from(backlogRevision)
    .where(eq(backlogRevision.projectId, input.projectId))
    .orderBy(desc(backlogRevision.revision))
    .limit(1);
  const records = [
    virtualRecord(input.projectId, ACTIVE_THREADS_KEY),
    projectPlan ? recordOfRow(projectPlan) : virtualRecord(input.projectId, PROJECT_PLAN_KEY),
    { ...virtualRecord(input.projectId, ISSUES_BACKLOG_KEY), revision: latest?.revision ?? 0 },
    ...rows.filter((row) => row.kind === "custom").map(recordOfRow),
  ].sort((a, b) => compareSortKeys(scratchpadSortKey(a), scratchpadSortKey(b)));
  const after = input.afterOpen;
  const remaining =
    after === undefined
      ? records
      : records.filter((record) => compareSortKeys(scratchpadSortKey(record), after) > 0);
  return {
    items: remaining.slice(0, input.limit),
    hasMore: remaining.length > input.limit,
  };
}

export interface ScratchpadNotesInput {
  projectId: string;
  ref: string;
  limit: number;
  beforeSeq?: string;
}

export async function listScratchpadNotes(
  db: Db,
  input: ScratchpadNotesInput,
): Promise<{ items: ScratchpadNote[]; hasMore: boolean } | undefined> {
  return withCoordinationRead(db, ({ tx }) => readScratchpadNotes(tx, input));
}

export async function readScratchpadNotes(
  tx: Transaction,
  input: ScratchpadNotesInput,
): Promise<{ items: ScratchpadNote[]; hasMore: boolean } | undefined> {
  const resolved = await resolveScratchpad(tx, input.projectId, input.ref);
  if (!resolved) return undefined;
  if (resolved.row === undefined) return { items: [], hasMore: false };
  const conditions: SQL[] = [
    eq(scratchpadNote.projectId, input.projectId),
    eq(scratchpadNote.scratchpadId, resolved.row.id),
  ];
  if (input.beforeSeq !== undefined) {
    conditions.push(sql`${scratchpadNote.seq} < ${input.beforeSeq}::bigint`);
  }
  const rows = await tx
    .select()
    .from(scratchpadNote)
    .where(and(...conditions))
    .orderBy(desc(scratchpadNote.seq))
    .limit(input.limit + 1);
  return { items: rows.slice(0, input.limit), hasMore: rows.length > input.limit };
}

export interface ScratchpadRevisionsInput {
  projectId: string;
  ref: string;
  limit: number;
  beforeRevision?: number;
}

export async function listScratchpadRevisions(
  db: Db,
  input: ScratchpadRevisionsInput,
): Promise<{ items: ScratchpadRevision[]; hasMore: boolean } | undefined> {
  return withCoordinationRead(db, ({ tx }) => readScratchpadRevisions(tx, input));
}

export async function readScratchpadRevisions(
  tx: Transaction,
  input: ScratchpadRevisionsInput,
): Promise<{ items: ScratchpadRevision[]; hasMore: boolean } | undefined> {
  const resolved = await resolveScratchpad(tx, input.projectId, input.ref);
  if (!resolved) return undefined;
  if (resolved.row === undefined) return { items: [], hasMore: false };
  const conditions: SQL[] = [
    eq(scratchpadRevision.projectId, input.projectId),
    eq(scratchpadRevision.scratchpadId, resolved.row.id),
  ];
  if (input.beforeRevision !== undefined) {
    conditions.push(sql`${scratchpadRevision.revision} < ${input.beforeRevision}`);
  }
  const rows = await tx
    .select()
    .from(scratchpadRevision)
    .where(and(...conditions))
    .orderBy(desc(scratchpadRevision.revision))
    .limit(input.limit + 1);
  return { items: rows.slice(0, input.limit), hasMore: rows.length > input.limit };
}

export interface BoundedList<T> {
  items: T[];
  complete: boolean;
}

function bounded<T>(rows: T[], limit: number): BoundedList<T> {
  return { items: rows.slice(0, limit), complete: rows.length <= limit };
}

export interface ActiveSessionView extends SessionView {
  claims: BoundedList<TaskView>;
  declaredScopes: Scope[];
  touchedScopeCount: number;
}

export interface ActiveThread {
  groupBy: "session";
  groupId: string;
  sessions: ActiveSessionView[];
}

export interface ActiveThreadsView {
  kind: "active_threads";
  asOf: Date;
  threads: BoundedList<ActiveThread>;
  handoffs: BoundedList<SessionView>;
}

export async function readActiveThreads(
  { tx, now }: CoordinationContext,
  projectId: string,
): Promise<ActiveThreadsView> {
  const liveRows = await tx
    .select()
    .from(agentSession)
    .where(and(eq(agentSession.projectId, projectId), liveSessionCondition(now)))
    .orderBy(desc(agentSession.lastHeartbeatAt), desc(agentSession.id))
    .limit(MAX_ACTIVE_THREADS + 1);
  const live = liveRows.slice(0, MAX_ACTIVE_THREADS);
  const handoffRows = await tx
    .select()
    .from(agentSession)
    .where(
      and(
        eq(agentSession.projectId, projectId),
        inArray(effectiveSessionStatusSql(now), ["ended", "abandoned"]) as SQL,
      ),
    )
    .orderBy(
      desc(sql`coalesce(${agentSession.endedAt}, ${agentSession.lastHeartbeatAt})`),
      desc(agentSession.id),
    )
    .limit(MAX_HANDOFFS + 1);
  const handoffs = handoffRows.slice(0, MAX_HANDOFFS);
  const numbers = await planNumbers(tx, projectId, [
    ...live.map((row) => row.attachedPlanId),
    ...handoffs.map((row) => row.attachedPlanId),
  ]);
  const view = (row: typeof agentSession.$inferSelect): SessionView => ({
    session: sessionState(row, now),
    attachedPlanNumber: row.attachedPlanId ? (numbers.get(row.attachedPlanId) ?? null) : null,
  });

  const liveIds = live.map((row) => row.id);
  const declared =
    liveIds.length === 0
      ? []
      : await tx
          .select()
          .from(scope)
          .where(and(inArray(scope.sessionId, liveIds), eq(scope.source, "declared")))
          .orderBy(asc(scope.createdAt), asc(scope.id));
  const touchedCounts =
    liveIds.length === 0
      ? []
      : await tx
          .select({ sessionId: scope.sessionId, count: sql<number>`count(*)::int` })
          .from(scope)
          .where(and(inArray(scope.sessionId, liveIds), eq(scope.source, "touched")))
          .groupBy(scope.sessionId);
  const declaredBySession = Map.groupBy(declared, (row) => row.sessionId);
  const touchedBySession = new Map(touchedCounts.map((row) => [row.sessionId, row.count]));

  const threads: ActiveThread[] = [];
  for (const row of live) {
    const claimRows = await selectTaskViews(tx)
      .where(and(eq(task.projectId, projectId), claimedBy(row.id), gt(task.leaseExpiresAt, now)))
      .orderBy(asc(task.claimedAt), asc(task.id))
      .limit(MAX_THREAD_CLAIMS + 1);
    threads.push({
      groupBy: "session",
      groupId: row.id,
      sessions: [
        {
          ...view(row),
          claims: bounded(
            claimRows.map((claim) => toTaskView(claim, now)),
            MAX_THREAD_CLAIMS,
          ),
          declaredScopes: (declaredBySession.get(row.id) ?? []).slice(0, MAX_DECLARED_SCOPES_SHOWN),
          touchedScopeCount: touchedBySession.get(row.id) ?? 0,
        },
      ],
    });
  }
  return {
    kind: "active_threads",
    asOf: now,
    threads: { items: threads, complete: liveRows.length <= MAX_ACTIVE_THREADS },
    handoffs: bounded(handoffRows.map(view), MAX_HANDOFFS),
  };
}

export interface ProjectPlanRollup {
  kind: "project_plan";
  asOf: Date;
  plans: BoundedList<PlanView>;
  blockers: BoundedList<TaskView>;
  decisions: BoundedList<{ event: Event; planNumber: number }>;
}

const OPEN_PLAN_ORDER = sql`case ${plan.status} when 'active' then 0 when 'paused' then 1 else 2 end`;

export async function readProjectPlanRollup(
  { tx, now }: CoordinationContext,
  projectId: string,
): Promise<ProjectPlanRollup> {
  const planRows = await tx
    .select()
    .from(plan)
    .where(and(eq(plan.projectId, projectId), inArray(plan.status, ["active", "paused", "draft"])))
    .orderBy(OPEN_PLAN_ORDER, desc(plan.number))
    .limit(MAX_PROJECT_PLAN_ITEMS + 1);
  const shown = planRows.slice(0, MAX_PROJECT_PLAN_ITEMS);
  const progress = await progressOf(
    tx,
    shown.map((row) => row.id),
  );
  const empty = { total: 0, todo: 0, inProgress: 0, blocked: 0, done: 0 };
  const blockerRows = await selectTaskViews(tx)
    .where(
      and(
        eq(task.projectId, projectId),
        eq(task.status, "blocked"),
        notInArray(plan.status, ["done", "abandoned"]),
      ),
    )
    .orderBy(desc(task.blockedAt), asc(task.id))
    .limit(MAX_PROJECT_PLAN_ITEMS + 1);
  const decisionRows = await tx
    .select()
    .from(event)
    .where(
      and(
        eq(event.projectId, projectId),
        eq(event.type, "plan.decision_recorded"),
        isNotNull(event.planId),
      ),
    )
    .orderBy(desc(event.seq))
    .limit(MAX_PROJECT_PLAN_DECISIONS + 1);
  const numbers = await planNumbers(
    tx,
    projectId,
    decisionRows.map((row) => row.planId),
  );
  return {
    kind: "project_plan",
    asOf: now,
    plans: {
      items: shown.map((row) => ({ plan: row, progress: progress.get(row.id) ?? { ...empty } })),
      complete: planRows.length <= MAX_PROJECT_PLAN_ITEMS,
    },
    blockers: bounded(
      blockerRows.map((row) => toTaskView(row, now)),
      MAX_PROJECT_PLAN_ITEMS,
    ),
    decisions: bounded(
      decisionRows.flatMap((row) => {
        const planNumber = row.planId ? numbers.get(row.planId) : undefined;
        return planNumber === undefined ? [] : [{ event: row, planNumber }];
      }),
      MAX_PROJECT_PLAN_DECISIONS,
    ),
  };
}

export type ScratchpadViewData = ActiveThreadsView | ProjectPlanRollup | BacklogView;

async function viewOf(
  context: CoordinationContext,
  record: ScratchpadRecord,
): Promise<ScratchpadViewData | null> {
  switch (record.kind) {
    case "active_threads":
      return readActiveThreads(context, record.projectId);
    case "project_plan":
      return readProjectPlanRollup(context, record.projectId);
    case "issues_backlog":
      return readBacklog(context, record.projectId);
    case "custom":
      return null;
  }
}

export async function getScratchpad(
  db: Db,
  projectId: string,
  ref: string,
): Promise<{ scratchpad: ScratchpadRecord; view: ScratchpadViewData | null } | undefined> {
  return withCoordinationRead(db, async (context) => {
    const resolved = await resolveScratchpad(context.tx, projectId, ref);
    if (!resolved) return undefined;
    const view = await viewOf(context, resolved.record);
    if (view?.kind === "issues_backlog") resolved.record.revision = view.revision;
    return { scratchpad: resolved.record, view };
  });
}

export function scratchpadKindOf(ref: string, projectId: string): ScratchpadKind | undefined {
  const key = UUID.test(ref)
    ? BUILT_IN_SCRATCHPAD_KEYS.find(
        (candidate) => builtInScratchpadId(projectId, candidate) === ref.toLowerCase(),
      )
    : ref;
  return key !== undefined && isBuiltInScratchpadKey(key) ? BUILT_IN_KINDS[key] : undefined;
}

export interface ProjectBriefingData {
  asOf: Date;
  projectPlan: { scratchpad: ScratchpadRecord; view: ProjectPlanRollup };
  activeThreads: { scratchpad: ScratchpadRecord; view: ActiveThreadsView };
  issuesBacklog: {
    scratchpad: ScratchpadRecord;
    view: BacklogView;
  };
  pinned: BoundedList<ScratchpadRecord>;
}

export async function getProjectBriefing(db: Db, projectId: string): Promise<ProjectBriefingData> {
  return withCoordinationRead(db, async (context) => {
    const { tx, now } = context;
    const projectPlan = await resolveBuiltIn(tx, projectId, PROJECT_PLAN_KEY);
    const backlog = await readBacklog(context, projectId);
    const pinnedRows = await tx
      .select()
      .from(scratchpad)
      .where(
        and(
          eq(scratchpad.projectId, projectId),
          isNotNull(scratchpad.pinnedPosition),
          isNull(scratchpad.archivedAt),
        ),
      )
      .orderBy(asc(scratchpad.pinnedPosition), sql`${scratchpad.key} collate "C"`)
      .limit(MAX_PINNED_SCRATCHPADS + 1);
    return {
      asOf: now,
      projectPlan: {
        scratchpad: projectPlan.record,
        view: await readProjectPlanRollup(context, projectId),
      },
      activeThreads: {
        scratchpad: virtualRecord(projectId, ACTIVE_THREADS_KEY),
        view: await readActiveThreads(context, projectId),
      },
      issuesBacklog: {
        scratchpad: { ...virtualRecord(projectId, ISSUES_BACKLOG_KEY), revision: backlog.revision },
        view: backlog,
      },
      pinned: bounded(pinnedRows.map(recordOfRow), MAX_PINNED_SCRATCHPADS),
    };
  });
}
