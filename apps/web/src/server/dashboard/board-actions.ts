import {
  backlogChangeSchema,
  idSchema,
  scratchpadBodySchema,
  scratchpadNoteTextSchema,
  scratchpadPurposeSchema,
  scratchpadRefSchema,
  scratchpadRevisionSchema,
  scratchpadTitleSchema,
} from "@hivemind/contract";
import {
  appendScratchpadNote,
  BacklogError,
  changeBacklog,
  type Db,
  describeFailure,
  type Principal,
  ProjectAccessLostError,
  recheckProjectAccess,
  resolveScratchpad,
  updateScratchpad,
  withCoordinationRead,
} from "@hivemind/db";
import { z } from "zod";

export type BoardActionFailure =
  | { ok: false; kind: "denied"; message: string }
  | { ok: false; kind: "invalid"; message: string }
  | { ok: false; kind: "error"; message: string };

export interface ScratchpadContent {
  revision: number;
  title: string;
  purpose: string | null;
  body: string;
}

export type SaveScratchpadResult =
  | { ok: true; revision: number; changed: boolean }
  | { ok: false; kind: "conflict"; message: string; current: ScratchpadContent }
  | BoardActionFailure;

export type AppendNoteResult = { ok: true; created: boolean } | BoardActionFailure;

export type BacklogActionResult =
  | { ok: true; revision: number; changed: boolean }
  | { ok: false; kind: "conflict"; message: string }
  | BoardActionFailure;

export const DASHBOARD_BACKLOG_OPS = ["move", "githubReviewed", "resolve"] as const;

const DENIED: BoardActionFailure = {
  ok: false,
  kind: "denied",
  message: "You no longer have access to this Project.",
};

export const BOARD_ACTION_FAILED = "The change could not be saved. Try again.";

const saveInputSchema = z.strictObject({
  projectId: idSchema,
  padRef: scratchpadRefSchema,
  expectedRevision: scratchpadRevisionSchema,
  title: scratchpadTitleSchema.optional(),
  purpose: scratchpadPurposeSchema.nullable().optional(),
  body: scratchpadBodySchema.nullable(),
});

const noteInputSchema = z.strictObject({
  projectId: idSchema,
  padRef: scratchpadRefSchema,
  noteId: idSchema,
  text: scratchpadNoteTextSchema,
});

const backlogInputSchema = z.strictObject({
  projectId: idSchema,
  expectedRevision: scratchpadRevisionSchema,
  change: backlogChangeSchema,
});

function invalid(error: z.ZodError): BoardActionFailure {
  const issue = error.issues[0];
  const field = issue?.path.join(".") || "input";
  return { ok: false, kind: "invalid", message: `Check ${field}: ${issue?.message ?? "invalid"}.` };
}

function failed(action: string, error: unknown): BoardActionFailure {
  if (error instanceof ProjectAccessLostError) return DENIED;
  console.error(`Dashboard ${action} failed: ${describeFailure(error)}`);
  return { ok: false, kind: "error", message: BOARD_ACTION_FAILED };
}

function userPrincipal(userId: string): Principal {
  return { kind: "user", userId };
}

async function currentContent(
  db: Db,
  projectId: string,
  padRef: string,
  userId: string,
): Promise<ScratchpadContent | null> {
  return withCoordinationRead(db, async ({ tx, now }) => {
    await recheckProjectAccess(tx, projectId, userPrincipal(userId), now);
    const resolved = await resolveScratchpad(tx, projectId, padRef);
    if (!resolved) return null;
    const { record } = resolved;
    return {
      revision: record.revision,
      title: record.title,
      purpose: record.purpose,
      body: record.body,
    };
  });
}

export async function saveScratchpad(
  db: Db,
  userId: string,
  input: unknown,
): Promise<SaveScratchpadResult> {
  const parsed = saveInputSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const { projectId, padRef, expectedRevision, title, purpose, body } = parsed.data;
  try {
    const outcome = await updateScratchpad(db, {
      projectId,
      principal: userPrincipal(userId),
      ref: padRef,
      expectedRevision,
      title,
      purpose,
      body,
    });
    switch (outcome.status) {
      case "ok":
        return { ok: true, revision: outcome.scratchpad.revision, changed: outcome.changed };
      case "stale_revision": {
        const current = await currentContent(db, projectId, padRef, userId);
        if (!current) return DENIED;
        return {
          ok: false,
          kind: "conflict",
          message: `Someone saved revision ${current.revision} while you were editing revision ${expectedRevision}.`,
          current,
        };
      }
      case "archived":
        return {
          ok: false,
          kind: "invalid",
          message: "This scratchpad is archived and accepts no changes.",
        };
      case "read_only":
        return { ok: false, kind: "invalid", message: "This scratchpad cannot be edited." };
      case "scratchpad_not_found":
        return DENIED;
      default:
        return { ok: false, kind: "invalid", message: "The change was refused." };
    }
  } catch (error) {
    return failed("scratchpad edit", error);
  }
}

export async function appendNote(
  db: Db,
  userId: string,
  input: unknown,
): Promise<AppendNoteResult> {
  const parsed = noteInputSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const { projectId, padRef, noteId, text } = parsed.data;
  try {
    const outcome = await appendScratchpadNote(db, {
      projectId,
      principal: userPrincipal(userId),
      ref: padRef,
      noteId,
      text,
    });
    switch (outcome.status) {
      case "created":
      case "replay":
        return { ok: true, created: outcome.status === "created" };
      case "archived":
        return {
          ok: false,
          kind: "invalid",
          message: "This scratchpad is archived and accepts no notes.",
        };
      case "scratchpad_not_found":
        return DENIED;
      default:
        return { ok: false, kind: "invalid", message: "The note was refused." };
    }
  } catch (error) {
    return failed("note", error);
  }
}

export async function applyBacklogChange(
  db: Db,
  userId: string,
  input: unknown,
): Promise<BacklogActionResult> {
  const parsed = backlogInputSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const { projectId, expectedRevision, change } = parsed.data;
  if (!(DASHBOARD_BACKLOG_OPS as readonly string[]).includes(change.op)) {
    return {
      ok: false,
      kind: "invalid",
      message: "The dashboard only moves entries, acknowledges reviews and resolves gates.",
    };
  }
  try {
    const outcome = await changeBacklog(db, {
      projectId,
      principal: userPrincipal(userId),
      expectedRevision,
      change,
    });
    if (outcome.status !== "ok") return DENIED;
    return { ok: true, revision: outcome.revision, changed: outcome.changed };
  } catch (error) {
    if (error instanceof BacklogError) {
      if (error.code === "CONFLICT") {
        return {
          ok: false,
          kind: "conflict",
          message: `${error.message.replace(/ Read 'hivemind backlog show' and retry\.$/, "")} The page has the latest queue; check it and try again.`,
        };
      }
      if (error.code === "NOT_FOUND" || error.code === "FORBIDDEN") {
        return { ok: false, kind: "invalid", message: error.message };
      }
      return { ok: false, kind: "invalid", message: error.message };
    }
    return failed("backlog change", error);
  }
}
