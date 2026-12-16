import { and, asc, count, eq, gt, inArray, ne, or, type SQL } from "drizzle-orm";
import {
  type CoordinationContext,
  type Transaction,
  withAuthorizedCoordinationLock,
  withCoordinationRead,
} from "./coordination.ts";
import { type EventPayloads, insertEvent } from "./event.ts";
import { sha256Hex } from "./fingerprint.ts";
import type { Db } from "./index.ts";
import { effectiveSessionStatus, isSessionLive, liveSessionCondition } from "./liveness.ts";
import { type Principal, samePrincipal, sessionOwner } from "./principal.ts";
import { type AgentSession, agentSession } from "./schema/coordination.ts";
import { type Scope, type ScopeSource, scope, scopeCollectionBatch } from "./schema/scope.ts";
import {
  findScopeOverlaps,
  normalizeDeclaredPattern,
  normalizeTouchedPath,
  type ScopeEntry,
  type ScopeIncompleteReason,
  ScopeMatchContext,
  type ScopeOverlap,
} from "./scope.ts";

export const MAX_DECLARED_SCOPES_PER_SESSION = 32;
export const MAX_TOUCHED_SCOPES_PER_SESSION = 96;
export const MAX_COLLECTION_BATCH_PATHS = 16;
export const MAX_COLLECTION_PATHS = 1024;
export const SCOPE_PAGE_DEFAULT_LIMIT = 50;
export const SCOPE_PAGE_MAX_LIMIT = 100;

export type ScopeConflictReason =
  | "session_not_live"
  | "declared_capacity"
  | "touched_scope"
  | "no_collection"
  | "obsolete_collection"
  | "manifest_conflict"
  | "manifest_missing"
  | "batch_out_of_range"
  | "batch_conflict"
  | "unrepresentable_paths"
  | "batches_missing"
  | "manifest_mismatch";

export type ScopeStoreFailure =
  | { status: "not_found" }
  | { status: "forbidden" }
  | { status: "conflict"; reason: ScopeConflictReason; message: string }
  | { status: "invalid"; reason: string; message: string };

export type ScopeStoreOutcome<T> = ({ status: "ok" } & T) | ScopeStoreFailure;

export interface OwnSessionInput {
  projectId: string;
  sessionId: string;
  principal: Principal;
}

export function isScopeComplete(
  session: Pick<AgentSession, "collectionComplete" | "scopeHistoryIncomplete">,
): boolean {
  return session.collectionComplete && !session.scopeHistoryIncomplete;
}

export function compareTouchedPaths(a: string, b: string): number {
  const left = a[Symbol.iterator]();
  const right = b[Symbol.iterator]();
  for (;;) {
    const l = left.next();
    const r = right.next();
    if (l.done || r.done) return (l.done ? 0 : 1) - (r.done ? 0 : 1);
    const difference = (l.value.codePointAt(0) ?? 0) - (r.value.codePointAt(0) ?? 0);
    if (difference !== 0) return difference;
  }
}

export function canonicalTouchedPaths(paths: Iterable<string>): string[] {
  return [...new Set(paths)].sort(compareTouchedPaths);
}

export function touchedPathsContentHash(paths: Iterable<string>): string {
  return sha256Hex(
    canonicalTouchedPaths(paths)
      .map((path) => `${path}\0`)
      .join(""),
  );
}

type SessionAccess = { status: "ok"; session: AgentSession } | ScopeStoreFailure;

async function ownLiveSession(
  { tx, now }: CoordinationContext,
  input: OwnSessionInput,
): Promise<SessionAccess> {
  const [session] = await tx
    .select()
    .from(agentSession)
    .where(and(eq(agentSession.id, input.sessionId), eq(agentSession.projectId, input.projectId)))
    .limit(1);
  if (!session) return { status: "not_found" };
  if (!samePrincipal(sessionOwner(session), input.principal)) return { status: "forbidden" };
  if (!isSessionLive(session, now)) {
    return conflict(
      "session_not_live",
      `Session ${session.id} is ${effectiveSessionStatus(session, now)}; its Scopes can no longer change.`,
    );
  }
  return { status: "ok", session };
}

function conflict(reason: ScopeConflictReason, message: string): ScopeStoreFailure {
  return { status: "conflict", reason, message };
}

function actorOf(input: OwnSessionInput) {
  return { ...input.principal, sessionId: input.sessionId };
}

async function loseCoverage(
  { tx, now }: CoordinationContext,
  input: OwnSessionInput,
  session: AgentSession,
  payload: EventPayloads["scope.coverage_lost"],
): Promise<void> {
  if (session.scopeHistoryIncomplete) return;
  await tx
    .update(agentSession)
    .set({ scopeHistoryIncomplete: true, updatedAt: now })
    .where(eq(agentSession.id, session.id));
  session.scopeHistoryIncomplete = true;
  await insertEvent(tx, {
    projectId: input.projectId,
    type: "scope.coverage_lost",
    payload,
    actor: actorOf(input),
    sessionId: session.id,
    now,
  });
}

export interface AddDeclaredScopeInput extends OwnSessionInput {
  pattern: string;
}

export async function addDeclaredScope(
  db: Db,
  input: AddDeclaredScopeInput,
): Promise<ScopeStoreOutcome<{ scope: Scope; created: boolean }>> {
  const normalized = normalizeDeclaredPattern(input.pattern);
  if (normalized.status === "invalid") {
    return { status: "invalid", reason: normalized.reason, message: normalized.message };
  }
  const value = normalized.pattern;

  return withAuthorizedCoordinationLock(db, input, async (context) => {
    const access = await ownLiveSession(context, input);
    if (access.status !== "ok") return access;
    const result = await declareScopes(context, input, [value]);
    if (result.status !== "ok") return result;
    const row = result.scopes.find((row) => row.value === value);
    if (!row) throw new Error("Missing declared Scope");
    return { status: "ok", scope: row, created: result.created };
  });
}

export async function declareScopes(
  { tx, now }: CoordinationContext,
  input: OwnSessionInput,
  patterns: string[],
): Promise<ScopeStoreOutcome<{ scopes: Scope[]; created: boolean }>> {
  const values = new Set<string>();
  for (const pattern of patterns) {
    const normalized = normalizeDeclaredPattern(pattern);
    if (normalized.status === "invalid") return normalized;
    values.add(normalized.pattern);
  }
  const existing = await tx
    .select()
    .from(scope)
    .where(and(eq(scope.sessionId, input.sessionId), eq(scope.source, "declared")));
  for (const row of existing) values.delete(row.value);
  if (!values.size) return { status: "ok", scopes: existing, created: false };
  if (existing.length + values.size > MAX_DECLARED_SCOPES_PER_SESSION) {
    return conflict(
      "declared_capacity",
      `Session ${input.sessionId} would exceed ${MAX_DECLARED_SCOPES_PER_SESSION} declared Scopes. Remove unused Scopes first.`,
    );
  }
  const rows = await tx
    .insert(scope)
    .values(
      [...values].map((value) => ({
        projectId: input.projectId,
        sessionId: input.sessionId,
        source: "declared" as const,
        value,
        createdAt: now,
      })),
    )
    .returning();
  for (const row of rows) {
    await insertEvent(tx, {
      projectId: input.projectId,
      type: "scope.added",
      payload: { scopeId: row.id, pattern: row.value },
      actor: actorOf(input),
      sessionId: input.sessionId,
      now,
    });
  }
  return { status: "ok", scopes: rows, created: true };
}

export interface RemoveScopeInput extends OwnSessionInput {
  scopeId: string;
}

export async function removeScope(
  db: Db,
  input: RemoveScopeInput,
): Promise<ScopeStoreOutcome<{ removed: boolean; scope: Scope | null }>> {
  return withAuthorizedCoordinationLock(db, input, async (context) => {
    const access = await ownLiveSession(context, input);
    if (access.status !== "ok") return access;
    const { tx, now } = context;

    const [row] = await tx
      .select()
      .from(scope)
      .where(and(eq(scope.id, input.scopeId), eq(scope.sessionId, input.sessionId)))
      .limit(1);
    if (!row) return { status: "ok", removed: false, scope: null };
    if (row.source === "touched") {
      return conflict(
        "touched_scope",
        `Scope ${row.id} is a touched path; touched Scopes stay for the Session's life.`,
      );
    }

    await tx.delete(scope).where(eq(scope.id, row.id));
    await insertEvent(tx, {
      projectId: input.projectId,
      type: "scope.removed",
      payload: { scopeId: row.id, pattern: row.value },
      actor: actorOf(input),
      sessionId: input.sessionId,
      now,
    });
    return { status: "ok", removed: true, scope: row };
  });
}

export interface ScopeCursor {
  createdAt: Date;
  id: string;
}

export interface ListScopesInput {
  projectId: string;
  sessionId?: string;
  source?: ScopeSource;
  limit?: number;
  after?: ScopeCursor | null;
}

function pageLimit(limit: number | undefined): number {
  if (limit === undefined) return SCOPE_PAGE_DEFAULT_LIMIT;
  return Math.min(Math.max(Math.trunc(limit), 1), SCOPE_PAGE_MAX_LIMIT);
}

export async function listScopes(
  db: Db,
  input: ListScopesInput,
): Promise<ScopeStoreOutcome<{ items: Scope[]; nextCursor: ScopeCursor | null }>> {
  return withCoordinationRead(db, (context) => readScopes(context, input));
}

export async function readScopes(
  { tx, now }: CoordinationContext,
  input: ListScopesInput,
): Promise<ScopeStoreOutcome<{ items: Scope[]; nextCursor: ScopeCursor | null }>> {
  const limit = pageLimit(input.limit);
  const conditions: (SQL | undefined)[] = [eq(scope.projectId, input.projectId)];
  if (input.sessionId !== undefined) {
    const [session] = await tx
      .select({ id: agentSession.id })
      .from(agentSession)
      .where(and(eq(agentSession.id, input.sessionId), eq(agentSession.projectId, input.projectId)))
      .limit(1);
    if (!session) return { status: "not_found" };
    conditions.push(eq(scope.sessionId, input.sessionId));
  } else {
    conditions.push(
      inArray(
        scope.sessionId,
        tx
          .select({ id: agentSession.id })
          .from(agentSession)
          .where(and(eq(agentSession.projectId, input.projectId), liveSessionCondition(now))),
      ),
    );
  }
  if (input.source !== undefined) conditions.push(eq(scope.source, input.source));
  if (input.after) {
    conditions.push(
      or(
        gt(scope.createdAt, input.after.createdAt),
        and(eq(scope.createdAt, input.after.createdAt), gt(scope.id, input.after.id)),
      ),
    );
  }

  const rows = await tx
    .select()
    .from(scope)
    .where(and(...conditions))
    .orderBy(asc(scope.createdAt), asc(scope.id))
    .limit(limit + 1);
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  const nextCursor =
    rows.length > limit && last ? { createdAt: last.createdAt, id: last.id } : null;
  return { status: "ok", items, nextCursor };
}

export interface CollectionState {
  sessionId: string;
  collectionId: string;
  expectedBatches: number | null;
  pathCount: number | null;
  contentHash: string | null;
  omittedPathCount: number | null;
  receivedBatchCount: number;
  collectionComplete: boolean;
  scopeHistoryIncomplete: boolean;
  scopeComplete: boolean;
}

export interface CollectionInput extends OwnSessionInput {
  collectionId: string;
}

type CollectionAccess = { status: "ok"; session: AgentSession } | ScopeStoreFailure;

async function currentCollection(
  context: CoordinationContext,
  input: CollectionInput,
): Promise<CollectionAccess> {
  const access = await ownLiveSession(context, input);
  if (access.status !== "ok") return access;
  const current = access.session.collectionId;
  if (current === null) {
    return conflict(
      "no_collection",
      `Session ${input.sessionId} has no collection; heartbeat to start one.`,
    );
  }
  if (current !== input.collectionId) {
    return conflict(
      "obsolete_collection",
      `Collection ${input.collectionId} is not current for Session ${input.sessionId}; a newer heartbeat replaced it.`,
    );
  }
  return access;
}

async function collectionState(
  tx: Transaction,
  session: AgentSession,
  collectionId: string,
): Promise<CollectionState> {
  const [received] = await tx
    .select({ n: count() })
    .from(scopeCollectionBatch)
    .where(
      and(
        eq(scopeCollectionBatch.sessionId, session.id),
        eq(scopeCollectionBatch.collectionId, collectionId),
      ),
    );
  const registered = session.collectionPathCount !== null;
  return {
    sessionId: session.id,
    collectionId,
    expectedBatches: session.collectionExpectedBatches,
    pathCount: session.collectionPathCount,
    contentHash: session.collectionContentHash,
    omittedPathCount: registered ? (session.collectionOmittedPathCount ?? 0) : null,
    receivedBatchCount: received?.n ?? 0,
    collectionComplete: session.collectionComplete,
    scopeHistoryIncomplete: session.scopeHistoryIncomplete,
    scopeComplete: isScopeComplete(session),
  };
}

export interface CollectionManifestInput extends CollectionInput {
  expectedBatches: number;
  pathCount: number;
  contentHash: string;
  omittedPathCount?: number;
}

const isCount = (value: number, max: number) =>
  Number.isSafeInteger(value) && value >= 0 && value <= max;

function manifestProblem(input: CollectionManifestInput): string | null {
  const { expectedBatches, pathCount } = input;
  if (!isCount(pathCount, MAX_COLLECTION_PATHS)) {
    return `pathCount must be an integer from 0 to ${MAX_COLLECTION_PATHS}.`;
  }
  if (!isCount(expectedBatches, MAX_COLLECTION_PATHS)) {
    return `expectedBatches must be an integer from 0 to ${MAX_COLLECTION_PATHS}.`;
  }
  if (
    expectedBatches > pathCount ||
    expectedBatches < Math.ceil(pathCount / MAX_COLLECTION_BATCH_PATHS)
  ) {
    return `expectedBatches must allow at most ${MAX_COLLECTION_BATCH_PATHS} and at least one path per batch.`;
  }
  if (!isCount(input.omittedPathCount ?? 0, Number.MAX_SAFE_INTEGER)) {
    return "omittedPathCount must be a nonnegative integer.";
  }
  if (!/^[0-9a-f]{64}$/.test(input.contentHash)) {
    return "contentHash must be a lowercase hex SHA-256 digest.";
  }
  return null;
}

export async function recordCollectionManifest(
  db: Db,
  input: CollectionManifestInput,
): Promise<ScopeStoreOutcome<{ collection: CollectionState; changed: boolean }>> {
  const problem = manifestProblem(input);
  if (problem) return { status: "invalid", reason: "invalid_manifest", message: problem };
  const omitted = input.omittedPathCount ?? 0;

  return withAuthorizedCoordinationLock(db, input, async (context) => {
    const access = await currentCollection(context, input);
    if (access.status !== "ok") return access;
    const { session } = access;
    const { tx, now } = context;

    if (session.collectionPathCount !== null) {
      const same =
        session.collectionExpectedBatches === input.expectedBatches &&
        session.collectionPathCount === input.pathCount &&
        session.collectionContentHash === input.contentHash &&
        (session.collectionOmittedPathCount ?? 0) === omitted;
      if (!same) {
        return conflict(
          "manifest_conflict",
          `Collection ${input.collectionId} already has a different manifest.`,
        );
      }
      return {
        status: "ok",
        collection: await collectionState(tx, session, input.collectionId),
        changed: false,
      };
    }

    const manifest = {
      collectionExpectedBatches: input.expectedBatches,
      collectionPathCount: input.pathCount,
      collectionContentHash: input.contentHash,
      collectionOmittedPathCount: omitted,
    };
    await tx
      .update(agentSession)
      .set({ ...manifest, updatedAt: now })
      .where(eq(agentSession.id, session.id));
    Object.assign(session, manifest);
    if (omitted > 0) {
      await loseCoverage(context, input, session, {
        collectionId: input.collectionId,
        reason: "omitted_paths",
        pathCount: omitted,
      });
    }
    return {
      status: "ok",
      collection: await collectionState(tx, session, input.collectionId),
      changed: true,
    };
  });
}

export interface CollectionBatchInput extends CollectionInput {
  batchIndex: number;
  paths: readonly string[];
}

export interface CollectionBatchResult {
  collection: CollectionState;
  changed: boolean;
  storedPathCount: number;
  overCapacityPathCount: number;
}

export async function uploadCollectionBatch(
  db: Db,
  input: CollectionBatchInput,
): Promise<ScopeStoreOutcome<CollectionBatchResult>> {
  const { paths, batchIndex } = input;
  if (!isCount(batchIndex, MAX_COLLECTION_PATHS - 1)) {
    return {
      status: "invalid",
      reason: "invalid_batch_index",
      message: `batchIndex must be an integer from 0 to ${MAX_COLLECTION_PATHS - 1}.`,
    };
  }
  if (paths.length === 0 || paths.length > MAX_COLLECTION_BATCH_PATHS) {
    return {
      status: "invalid",
      reason: "invalid_batch_size",
      message: `A batch carries 1 to ${MAX_COLLECTION_BATCH_PATHS} paths.`,
    };
  }
  let unrepresentable = 0;
  for (const [index, path] of paths.entries()) {
    const result = normalizeTouchedPath(path);
    if (result.status === "invalid") {
      return {
        status: "invalid",
        reason: "invalid_path",
        message: `paths[${index}]: ${result.message}`,
      };
    }
    if (result.status === "incomplete") unrepresentable++;
    const previous = paths[index - 1];
    if (previous !== undefined && compareTouchedPaths(previous, path) >= 0) {
      return {
        status: "invalid",
        reason: "unordered_paths",
        message: "Batch paths must be distinct and in ascending code point order.",
      };
    }
  }
  const fingerprint = unrepresentable === 0 ? touchedPathsContentHash(paths) : null;

  return withAuthorizedCoordinationLock(db, input, async (context) => {
    const access = await currentCollection(context, input);
    if (access.status !== "ok") return access;
    const { session } = access;
    const { tx, now } = context;

    if (session.collectionExpectedBatches === null) {
      return conflict(
        "manifest_missing",
        `Register the manifest of collection ${input.collectionId} before uploading batches.`,
      );
    }
    if (batchIndex >= session.collectionExpectedBatches) {
      return conflict(
        "batch_out_of_range",
        `Collection ${input.collectionId} has ${session.collectionExpectedBatches} batches; index ${batchIndex} is out of range.`,
      );
    }
    if (fingerprint === null) {
      await loseCoverage(context, input, session, {
        collectionId: input.collectionId,
        reason: "unrepresentable_paths",
        pathCount: unrepresentable,
      });
      return conflict(
        "unrepresentable_paths",
        `${unrepresentable} path(s) are not valid UTF-8 or exceed 256 bytes; touched-path coverage is incomplete for the rest of this Session.`,
      );
    }

    const [receipt] = await tx
      .select()
      .from(scopeCollectionBatch)
      .where(
        and(
          eq(scopeCollectionBatch.sessionId, session.id),
          eq(scopeCollectionBatch.collectionId, input.collectionId),
          eq(scopeCollectionBatch.batchIndex, batchIndex),
        ),
      )
      .limit(1);
    const existing = await tx
      .select({ value: scope.value })
      .from(scope)
      .where(
        and(
          eq(scope.sessionId, session.id),
          eq(scope.source, "touched"),
          inArray(scope.value, [...paths]),
        ),
      );
    const present = new Set(existing.map((row) => row.value));

    if (receipt) {
      const replay =
        receipt.fingerprint === fingerprint &&
        receipt.paths.length === paths.length &&
        receipt.paths.every((path, index) => path === paths[index]);
      if (!replay) {
        return conflict(
          "batch_conflict",
          `Batch ${batchIndex} of collection ${input.collectionId} was already accepted with different paths.`,
        );
      }
      return {
        status: "ok",
        collection: await collectionState(tx, session, input.collectionId),
        changed: false,
        storedPathCount: present.size,
        overCapacityPathCount: paths.length - present.size,
      };
    }

    await tx.insert(scopeCollectionBatch).values({
      projectId: input.projectId,
      sessionId: session.id,
      collectionId: input.collectionId,
      batchIndex,
      paths: [...paths],
      fingerprint,
      createdAt: now,
    });

    const [touched] = await tx
      .select({ n: count() })
      .from(scope)
      .where(and(eq(scope.sessionId, session.id), eq(scope.source, "touched")));
    const room = Math.max(0, MAX_TOUCHED_SCOPES_PER_SESSION - (touched?.n ?? 0));
    const fresh = paths.filter((path) => !present.has(path));
    const accepted = fresh.slice(0, room);
    const overCapacity = fresh.length - accepted.length;

    if (accepted.length > 0) {
      await tx.insert(scope).values(
        accepted.map((value) => ({
          projectId: input.projectId,
          sessionId: session.id,
          source: "touched" as const,
          value,
          createdAt: now,
        })),
      );
      await insertEvent(tx, {
        projectId: input.projectId,
        type: "scope.touched",
        payload: { collectionId: input.collectionId, paths: accepted },
        actor: actorOf(input),
        sessionId: session.id,
        now,
      });
    }
    if (overCapacity > 0) {
      await loseCoverage(context, input, session, {
        collectionId: input.collectionId,
        reason: "touched_capacity",
        pathCount: overCapacity,
      });
    }
    return {
      status: "ok",
      collection: await collectionState(tx, session, input.collectionId),
      changed: true,
      storedPathCount: present.size + accepted.length,
      overCapacityPathCount: overCapacity,
    };
  });
}

export async function finalizeCollection(
  db: Db,
  input: CollectionInput,
): Promise<ScopeStoreOutcome<{ collection: CollectionState; changed: boolean }>> {
  return withAuthorizedCoordinationLock(db, input, async (context) => {
    const access = await currentCollection(context, input);
    if (access.status !== "ok") return access;
    const { session } = access;
    const { tx, now } = context;

    const expected = session.collectionExpectedBatches;
    if (expected === null || session.collectionPathCount === null) {
      return conflict(
        "manifest_missing",
        `Register the manifest of collection ${input.collectionId} before finalizing it.`,
      );
    }
    if (session.collectionComplete) {
      return {
        status: "ok",
        collection: await collectionState(tx, session, input.collectionId),
        changed: false,
      };
    }

    const receipts = await tx
      .select({ batchIndex: scopeCollectionBatch.batchIndex, paths: scopeCollectionBatch.paths })
      .from(scopeCollectionBatch)
      .where(
        and(
          eq(scopeCollectionBatch.sessionId, session.id),
          eq(scopeCollectionBatch.collectionId, input.collectionId),
        ),
      );
    const indexes = new Set(receipts.map((receipt) => receipt.batchIndex));
    let missing = 0;
    for (let index = 0; index < expected; index++) if (!indexes.has(index)) missing++;
    if (missing > 0) {
      return conflict(
        "batches_missing",
        `Collection ${input.collectionId} is missing ${missing} of ${expected} batches.`,
      );
    }

    const all = receipts.flatMap((receipt) => receipt.paths);
    const distinct = new Set(all);
    if (
      all.length !== distinct.size ||
      distinct.size !== session.collectionPathCount ||
      touchedPathsContentHash(distinct) !== session.collectionContentHash
    ) {
      return conflict(
        "manifest_mismatch",
        `The accepted batches of collection ${input.collectionId} do not match its manifest.`,
      );
    }

    await tx
      .update(agentSession)
      .set({ collectionComplete: true, updatedAt: now })
      .where(eq(agentSession.id, session.id));
    session.collectionComplete = true;
    await insertEvent(tx, {
      projectId: input.projectId,
      type: "scope.collection_finalized",
      payload: { collectionId: input.collectionId, pathCount: distinct.size },
      actor: actorOf(input),
      sessionId: session.id,
      now,
    });
    return {
      status: "ok",
      collection: await collectionState(tx, session, input.collectionId),
      changed: true,
    };
  });
}

export interface OverlapScope {
  id: string;
  source: ScopeSource;
  value: string;
}

export interface ScopeOverlapItem {
  sessionId: string;
  otherSessionId: string;
  scope: OverlapScope;
  otherScope: OverlapScope;
  kind: "overlap" | "possible";
  witness: string | null;
}

export type OverlapIncompleteReason =
  | { kind: "candidates_continued" }
  | { kind: "results_continued" }
  | { kind: "earlier_page_incomplete" }
  | { kind: "sessions_capped"; limit: number }
  | { kind: "comparison_budget_exhausted"; sessionIds: string[]; skippedComparisons: number }
  | { kind: "state_budget_exhausted"; pairs: number }
  | { kind: "invalid_scope"; sessionId: string; scopeId: string | null }
  | { kind: "scope_incomplete"; sessionIds: string[] };

interface ComparedSession {
  id: string;
  collectionComplete: boolean;
  scopeHistoryIncomplete: boolean;
}

function scopeIndex(rows: readonly Scope[]) {
  const byKey = new Map<string, Scope>();
  const key = (sessionId: string, source: ScopeSource, value: string) =>
    `${sessionId}\0${source}\0${value}`;
  for (const row of rows) {
    byKey.set(key(row.sessionId, row.source, row.value), row);
    if (row.source === "declared") {
      const normalized = normalizeDeclaredPattern(row.value);
      if (normalized.status === "valid") {
        const normalizedKey = key(row.sessionId, row.source, normalized.pattern);
        if (!byKey.has(normalizedKey)) byKey.set(normalizedKey, row);
      }
    }
  }
  return (sessionId: string, source: ScopeSource, value: string): OverlapScope => {
    const row = byKey.get(key(sessionId, source, value));
    if (!row) throw new Error(`no stored Scope for ${sessionId} ${source} ${value}`);
    return { id: row.id, source: row.source, value: row.value };
  };
}

function compareSelected(
  context: ScopeMatchContext,
  selectedSessionId: string,
  rows: readonly Scope[],
): { items: ScopeOverlapItem[]; reasons: OverlapIncompleteReason[] } {
  const entries: ScopeEntry[] = rows.map((row) => ({
    sessionId: row.sessionId,
    source: row.source,
    value: row.value,
  }));
  const report = findScopeOverlaps({ selectedSessionId, entries }, context);
  const lookup = scopeIndex(rows);
  const item = (overlap: ScopeOverlap, kind: "overlap" | "possible", witness: string | null) => ({
    sessionId: selectedSessionId,
    otherSessionId: overlap.sessionId,
    scope: lookup(selectedSessionId, overlap.selected.source, overlap.selected.value),
    otherScope: lookup(overlap.sessionId, overlap.other.source, overlap.other.value),
    kind,
    witness,
  });
  const items: ScopeOverlapItem[] = report.overlaps.map((overlap) =>
    item(overlap, "overlap", overlap.witness),
  );
  const reasons: OverlapIncompleteReason[] = [];
  let statePairs = 0;
  for (const reason of report.incomplete) {
    reasons.push(...matcherReason(reason, rows));
    if (reason.kind === "state_budget_exhausted") {
      statePairs++;
      items.push(
        item(
          {
            sessionId: reason.sessionId,
            selected: reason.selected,
            other: reason.other,
            witness: "",
          },
          "possible",
          null,
        ),
      );
    }
  }
  if (statePairs > 0) reasons.push({ kind: "state_budget_exhausted", pairs: statePairs });
  return { items, reasons };
}

function matcherReason(
  reason: ScopeIncompleteReason,
  rows: readonly Scope[],
): OverlapIncompleteReason[] {
  switch (reason.kind) {
    case "invalid_entry": {
      const row = rows.find(
        (candidate) =>
          candidate.sessionId === reason.sessionId &&
          candidate.source === reason.source &&
          candidate.value === reason.value,
      );
      return [{ kind: "invalid_scope", sessionId: reason.sessionId, scopeId: row?.id ?? null }];
    }
    case "comparison_budget_exhausted":
      return [
        {
          kind: "comparison_budget_exhausted",
          sessionIds: reason.sessionIds,
          skippedComparisons: reason.skippedComparisons,
        },
      ];
    case "state_budget_exhausted":
      return [];
  }
}

const sessionColumns = {
  id: agentSession.id,
  collectionComplete: agentSession.collectionComplete,
  scopeHistoryIncomplete: agentSession.scopeHistoryIncomplete,
};

function scopeIncompleteReason(sessions: readonly ComparedSession[]): OverlapIncompleteReason[] {
  const sessionIds = sessions.filter((session) => !isScopeComplete(session)).map((s) => s.id);
  return sessionIds.length > 0 ? [{ kind: "scope_incomplete", sessionIds }] : [];
}

function overlapWarning(reasons: readonly OverlapIncompleteReason[]): string | null {
  if (reasons.length === 0) return null;
  const kinds = [...new Set(reasons.map((reason) => reason.kind))].join(", ");
  return `Possible overlaps were not ruled out (${kinds}); this is not an all-clear.`;
}

export interface OverlapCursor {
  candidatesAfter: string | null;
  resultOffset: number;
  earlierIncomplete: boolean;
}

export interface CheckScopeOverlapInput {
  projectId: string;
  sessionId: string;
  cursor?: OverlapCursor | null;
  candidateLimit?: number;
  resultLimit?: number;
}

export interface ScopeOverlapPage {
  sessionId: string;
  selectedLive: boolean;
  items: ScopeOverlapItem[];
  nextCursor: OverlapCursor | null;
  complete: boolean;
  reasons: OverlapIncompleteReason[];
  incompleteSessionIds: string[];
  warning: string | null;
}

export async function checkScopeOverlap(
  db: Db,
  input: CheckScopeOverlapInput,
): Promise<ScopeStoreOutcome<ScopeOverlapPage>> {
  const candidateLimit = pageLimit(input.candidateLimit);
  const resultLimit = pageLimit(input.resultLimit);
  const cursor = input.cursor ?? null;
  const resultOffset = Math.max(0, Math.trunc(cursor?.resultOffset ?? 0));

  return withCoordinationRead(db, async ({ tx, now }) => {
    const [selected] = await tx
      .select()
      .from(agentSession)
      .where(and(eq(agentSession.id, input.sessionId), eq(agentSession.projectId, input.projectId)))
      .limit(1);
    if (!selected) return { status: "not_found" };

    const conditions: (SQL | undefined)[] = [
      eq(agentSession.projectId, input.projectId),
      ne(agentSession.id, selected.id),
      liveSessionCondition(now),
    ];
    if (cursor?.candidatesAfter) conditions.push(gt(agentSession.id, cursor.candidatesAfter));
    const fetched = await tx
      .select(sessionColumns)
      .from(agentSession)
      .where(and(...conditions))
      .orderBy(asc(agentSession.id))
      .limit(candidateLimit + 1);
    const candidates = fetched.slice(0, candidateLimit);
    const moreCandidates = fetched.length > candidateLimit;

    const compared: ComparedSession[] = [selected, ...candidates];
    const rows = await tx
      .select()
      .from(scope)
      .where(
        and(
          eq(scope.projectId, input.projectId),
          inArray(
            scope.sessionId,
            compared.map((session) => session.id),
          ),
        ),
      )
      .orderBy(asc(scope.sessionId), asc(scope.source), asc(scope.value));

    const { items, reasons: gaps } = compareSelected(new ScopeMatchContext(), selected.id, rows);
    gaps.push(...scopeIncompleteReason(compared));

    const pageItems = items.slice(resultOffset, resultOffset + resultLimit);
    const moreResults = items.length > resultOffset + resultLimit;
    const earlierIncomplete = (cursor?.earlierIncomplete ?? false) || gaps.length > 0;

    const reasons: OverlapIncompleteReason[] = [...gaps];
    if (cursor?.earlierIncomplete) reasons.push({ kind: "earlier_page_incomplete" });
    if (moreResults) reasons.push({ kind: "results_continued" });
    if (moreCandidates) reasons.push({ kind: "candidates_continued" });

    let nextCursor: OverlapCursor | null = null;
    if (moreResults) {
      nextCursor = {
        candidatesAfter: cursor?.candidatesAfter ?? null,
        resultOffset: resultOffset + resultLimit,
        earlierIncomplete,
      };
    } else if (moreCandidates) {
      nextCursor = {
        candidatesAfter: candidates.at(-1)?.id ?? null,
        resultOffset: 0,
        earlierIncomplete,
      };
    }

    return {
      status: "ok",
      sessionId: selected.id,
      selectedLive: isSessionLive(selected, now),
      items: pageItems,
      nextCursor,
      complete: reasons.length === 0,
      reasons,
      incompleteSessionIds: compared.filter((s) => !isScopeComplete(s)).map((s) => s.id),
      warning: overlapWarning(reasons),
    };
  });
}

export interface ProjectOverlapSummary {
  sessionIds: string[];
  overlaps: ScopeOverlapItem[];
  complete: boolean;
  reasons: OverlapIncompleteReason[];
  incompleteSessionIds: string[];
  warning: string | null;
}

export async function summarizeProjectOverlaps(
  { tx, now }: CoordinationContext,
  input: { projectId: string; sessionLimit?: number; overlapLimit?: number },
): Promise<ProjectOverlapSummary> {
  const sessionLimit = pageLimit(input.sessionLimit);
  const overlapLimit = pageLimit(input.overlapLimit);

  const { sessions, rows, capped } = await readLiveScopes(
    { tx, now },
    input.projectId,
    sessionLimit,
  );

  const context = new ScopeMatchContext();
  const items: ScopeOverlapItem[] = [];
  const reasons: OverlapIncompleteReason[] = [];
  const bySession = Map.groupBy(rows, (row) => row.sessionId);
  sessions.forEach((selected, index) => {
    const later = new Set(sessions.slice(index + 1).map((session) => session.id));
    const pairRows = [
      ...(bySession.get(selected.id) ?? []),
      ...rows.filter((row) => later.has(row.sessionId)),
    ];
    if (later.size === 0) return;
    const result = compareSelected(context, selected.id, pairRows);
    items.push(...result.items);
    for (const reason of result.reasons) {
      if (!reasons.some((seen) => JSON.stringify(seen) === JSON.stringify(reason))) {
        reasons.push(reason);
      }
    }
  });
  if (sessions.length > 1) reasons.push(...scopeIncompleteReason(sessions));
  if (capped) reasons.push({ kind: "sessions_capped", limit: sessionLimit });
  if (items.length > overlapLimit) reasons.push({ kind: "results_continued" });

  return {
    sessionIds: sessions.map((session) => session.id),
    overlaps: items.slice(0, overlapLimit),
    complete: reasons.length === 0,
    reasons,
    incompleteSessionIds: sessions.filter((s) => !isScopeComplete(s)).map((s) => s.id),
    warning: overlapWarning(reasons),
  };
}

export async function readLiveScopes(
  { tx, now }: CoordinationContext,
  projectId: string,
  sessionLimit: number,
  exclude?: string,
) {
  const fetched = await tx
    .select(sessionColumns)
    .from(agentSession)
    .where(
      and(
        eq(agentSession.projectId, projectId),
        liveSessionCondition(now),
        exclude ? ne(agentSession.id, exclude) : undefined,
      ),
    )
    .orderBy(asc(agentSession.id))
    .limit(sessionLimit + 1);
  const sessions = fetched.slice(0, sessionLimit);
  const rows =
    sessions.length === 0
      ? []
      : await tx
          .select()
          .from(scope)
          .where(
            and(
              eq(scope.projectId, projectId),
              inArray(
                scope.sessionId,
                sessions.map((session) => session.id),
              ),
            ),
          )
          .orderBy(asc(scope.sessionId), asc(scope.source), asc(scope.value));

  return { sessions, rows, capped: fetched.length > sessionLimit };
}
