import { eq } from "drizzle-orm";
import type { Transaction } from "./coordination.ts";
import type { EventType } from "./event.ts";
import { type Principal, samePrincipal, sessionOwner } from "./principal.ts";
import { type Adr, adr } from "./schema/adr.ts";
import {
  type AgentSession,
  agentSession,
  type Plan,
  plan,
  type Task,
  task,
} from "./schema/coordination.ts";
import { type Event, event } from "./schema/event.ts";
import {
  type Scratchpad,
  type ScratchpadNote,
  scratchpad,
  scratchpadNote,
} from "./schema/scratchpad.ts";

export type CreationKind =
  | "plan"
  | "task"
  | "session"
  | "pickup"
  | "plan_log"
  | "plan_decision"
  | "adr"
  | "scratchpad"
  | "scratchpad_note";

const EVENT_CREATION_TYPES: { readonly [K in CreationKind]: EventType | null } = {
  plan: null,
  task: null,
  session: null,
  pickup: "backlog.pickup",
  plan_log: "plan.log_appended",
  plan_decision: "plan.decision_recorded",
  adr: null,
  scratchpad: null,
  scratchpad_note: null,
};

export interface CreationRows {
  plan: Plan;
  task: Task;
  session: AgentSession;
  pickup: Event;
  plan_log: Event;
  plan_decision: Event;
  adr: Adr;
  scratchpad: Scratchpad;
  scratchpad_note: ScratchpadNote;
}

export interface CreationRequest<K extends CreationKind> {
  kind: K;
  projectId: string;
  id: string;
  principal: Principal;
  fingerprint: string;
}

export type CreationOutcome<R> =
  | { status: "created"; row: R }
  | { status: "replay"; row: R }
  | { status: "conflict" }
  | { status: "not_found" };

interface StoredCreation {
  projectId: string;
  sameAction: boolean;
  principal: Principal | null;
  fingerprint: string | null;
}

async function findCreation<K extends CreationKind>(
  tx: Transaction,
  kind: K,
  id: string,
): Promise<{ row: CreationRows[K]; stored: StoredCreation } | undefined> {
  if (kind === "plan" || kind === "task") {
    const table = kind === "plan" ? plan : task;
    const [row] = await tx.select().from(table).where(eq(table.id, id)).limit(1);
    if (!row) return undefined;
    return {
      row: row as CreationRows[K],
      stored: {
        projectId: row.projectId,
        sameAction: true,
        principal:
          row.createdByKind === "user" && row.createdByUserId
            ? { kind: "user", userId: row.createdByUserId }
            : row.createdByKind === "project_key" && row.createdByKeyId
              ? { kind: "project_key", keyId: row.createdByKeyId }
              : null,
        fingerprint: row.creationFingerprint,
      },
    };
  }
  if (kind === "session") {
    const [row] = await tx.select().from(agentSession).where(eq(agentSession.id, id)).limit(1);
    if (!row) return undefined;
    return {
      row: row as CreationRows[K],
      stored: {
        projectId: row.projectId,
        sameAction: true,
        principal: sessionOwner(row),
        fingerprint: row.creationFingerprint,
      },
    };
  }
  if (kind === "scratchpad") {
    const [row] = await tx.select().from(scratchpad).where(eq(scratchpad.id, id)).limit(1);
    if (!row) return undefined;
    return {
      row: row as CreationRows[K],
      stored: {
        projectId: row.projectId,
        sameAction: row.kind === "custom",
        principal: principalOf(row.createdByKind, row.createdByUserId, row.createdByKeyId),
        fingerprint: row.creationFingerprint,
      },
    };
  }
  if (kind === "scratchpad_note") {
    const [row] = await tx.select().from(scratchpadNote).where(eq(scratchpadNote.id, id)).limit(1);
    if (!row) return undefined;
    return {
      row: row as CreationRows[K],
      stored: {
        projectId: row.projectId,
        sameAction: true,
        principal: principalOf(row.actorKind, row.actorUserId, row.actorKeyId),
        fingerprint: row.creationFingerprint,
      },
    };
  }
  if (kind === "adr") {
    const [row] = await tx.select().from(adr).where(eq(adr.id, id)).limit(1);
    if (!row) return undefined;
    return {
      row: row as CreationRows[K],
      stored: {
        projectId: row.projectId,
        sameAction: row.reservedByKind !== null,
        principal:
          row.reservedByKind === "user" && row.reservedByUserId
            ? { kind: "user", userId: row.reservedByUserId }
            : row.reservedByKind === "project_key" && row.reservedByKeyId
              ? { kind: "project_key", keyId: row.reservedByKeyId }
              : null,
        fingerprint: row.creationFingerprint,
      },
    };
  }
  const [row] = await tx.select().from(event).where(eq(event.id, id)).limit(1);
  if (!row) return undefined;
  return {
    row: row as CreationRows[K],
    stored: {
      projectId: row.projectId,
      sameAction: row.type === EVENT_CREATION_TYPES[kind],
      principal:
        row.actorKind === "user" && row.actorUserId
          ? { kind: "user", userId: row.actorUserId }
          : row.actorKind === "project_key" && row.actorKeyId
            ? { kind: "project_key", keyId: row.actorKeyId }
            : null,
      fingerprint: row.creationFingerprint,
    },
  };
}

function principalOf(
  kind: "user" | "project_key",
  userId: string | null,
  keyId: string | null,
): Principal | null {
  if (kind === "user" && userId) return { kind: "user", userId };
  if (kind === "project_key" && keyId) return { kind: "project_key", keyId };
  return null;
}

function judge<R>(
  request: CreationRequest<CreationKind>,
  found: { row: R; stored: StoredCreation },
): CreationOutcome<R> {
  const { stored } = found;
  if (stored.projectId !== request.projectId) return { status: "not_found" };
  const same =
    stored.sameAction &&
    stored.principal !== null &&
    samePrincipal(stored.principal, request.principal) &&
    stored.fingerprint === request.fingerprint;
  return same ? { status: "replay", row: found.row } : { status: "conflict" };
}

const PRIMARY_KEYS: Record<CreationKind, string> = {
  plan: "plan_pkey",
  task: "task_pkey",
  session: "agent_session_pkey",
  pickup: "event_pkey",
  plan_log: "event_pkey",
  plan_decision: "event_pkey",
  adr: "adr_pkey",
  scratchpad: "scratchpad_pkey",
  scratchpad_note: "scratchpad_note_pkey",
};

function isUniqueViolation(error: unknown, constraint: string): boolean {
  const candidates = [error, (error as { cause?: unknown } | null)?.cause];
  return candidates.some(
    (candidate) =>
      typeof candidate === "object" &&
      candidate !== null &&
      (candidate as { code?: unknown }).code === "23505" &&
      (candidate as { constraint?: unknown }).constraint === constraint,
  );
}

export async function createOnce<K extends CreationKind>(
  tx: Transaction,
  request: CreationRequest<K>,
  create: (tx: Transaction) => Promise<CreationRows[K]>,
): Promise<CreationOutcome<CreationRows[K]>> {
  const existing = await findCreation(tx, request.kind, request.id);
  if (existing) return judge(request, existing);

  try {
    const row = await tx.transaction((savepoint) => create(savepoint));
    return { status: "created", row };
  } catch (error) {
    if (!isUniqueViolation(error, PRIMARY_KEYS[request.kind])) throw error;
    const winner = await findCreation(tx, request.kind, request.id);
    if (!winner) throw error;
    return judge(request, winner);
  }
}
