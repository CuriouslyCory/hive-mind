"use server";

import { refresh } from "next/cache";
import {
  type AppendNoteResult,
  appendNote,
  applyBacklogChange,
  type BacklogActionResult,
  type BoardActionFailure,
  type SaveScratchpadResult,
  saveScratchpad,
} from "../../../../server/dashboard/board-actions";
import { listCollaborators, saveAccess } from "../../../../server/dashboard/project-access";
import { getDb } from "../../../../server/db";
import { getFreshLoginSession } from "../../../../server/login-session";

const SIGNED_OUT: BoardActionFailure = {
  ok: false,
  kind: "denied",
  message: "Your sign-in has ended. Sign in again; your draft is still here.",
};

async function signedInUserId(): Promise<string | null> {
  const signedIn = await getFreshLoginSession();
  return signedIn?.user.id ?? null;
}

export async function saveScratchpadAction(input: unknown): Promise<SaveScratchpadResult> {
  const userId = await signedInUserId();
  if (!userId) return SIGNED_OUT;
  const result = await saveScratchpad(getDb(), userId, input);
  if (result.ok) refresh();
  return result;
}

export async function appendNoteAction(input: unknown): Promise<AppendNoteResult> {
  const userId = await signedInUserId();
  if (!userId) return SIGNED_OUT;
  const result = await appendNote(getDb(), userId, input);
  if (result.ok) refresh();
  return result;
}

export async function changeBacklogAction(input: unknown): Promise<BacklogActionResult> {
  const userId = await signedInUserId();
  if (!userId) return SIGNED_OUT;
  const result = await applyBacklogChange(getDb(), userId, input);
  if (result.ok || result.kind === "conflict") refresh();
  return result;
}

export async function loadCollaboratorsAction(projectId: string) {
  const userId = await signedInUserId();
  if (!userId) return SIGNED_OUT;
  return listCollaborators(getDb(), userId, projectId);
}

export async function saveAccessAction(input: unknown) {
  const userId = await signedInUserId();
  if (!userId) return SIGNED_OUT;
  const result = await saveAccess(getDb(), userId, input);
  if (result.ok) refresh();
  return result;
}
