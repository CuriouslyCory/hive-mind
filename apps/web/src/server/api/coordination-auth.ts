import type { ProjectKeyPermission } from "@hivemind/contract";
import type {
  CreationFailure,
  Db,
  PlanClosed,
  PlanNotFound,
  Principal,
  ProjectAccessLostError,
  SessionEnded,
  SessionForbidden,
  SessionNotFound,
} from "@hivemind/db";
import type { project } from "@hivemind/db/schema";
import type { ORPCError } from "@orpc/server";
import { apiError, projectNotFound, requireReadableProject } from "./authorize";
import { invalidCursor } from "./keyset";
import type { ApiPrincipal } from "./principal";

type ProjectRow = typeof project.$inferSelect;

export interface ProjectAccess {
  project: ProjectRow;
  principal: Principal;
}

export async function authorizeProject(
  db: Db,
  principal: ApiPrincipal,
  projectId: string,
  permissions: readonly ProjectKeyPermission[],
): Promise<ProjectAccess> {
  const row = await requireReadableProject(db, principal, projectId);
  if (principal.kind === "projectKey") {
    const missing = permissions.filter((permission) => !principal.permissions.includes(permission));
    if (missing.length > 0) {
      throw apiError("FORBIDDEN", `This Project key lacks the ${missing.join(", ")} permission.`);
    }
  }
  return { project: row, principal: toDbPrincipal(principal) };
}

export function accessLostError(error: ProjectAccessLostError) {
  return error.reason === "key_unusable" ? apiError("UNAUTHORIZED") : projectNotFound();
}

export function toDbPrincipal(principal: ApiPrincipal): Principal {
  return principal.kind === "user"
    ? { kind: "user", userId: principal.user.id }
    : { kind: "project_key", keyId: principal.keyId };
}

export function planNotFound() {
  return apiError("NOT_FOUND", "Plan not found.");
}

export function adrNotFound() {
  return apiError("NOT_FOUND", "ADR not found.");
}

export function sessionNotFound() {
  return apiError("NOT_FOUND", "Session not found.");
}

export function sessionForbidden() {
  return apiError(
    "FORBIDDEN",
    "The Session belongs to another User or Project key; only its owner can change it or act through it.",
  );
}

export type CoordinationFailure =
  | PlanNotFound
  | PlanClosed
  | SessionNotFound
  | SessionForbidden
  | SessionEnded
  | CreationFailure
  | { status: "invalid_transition"; from: string; to: string }
  | { status: "unfinished_tasks"; count: number };

export function coordinationError(failure: CoordinationFailure) {
  switch (failure.status) {
    case "plan_not_found":
      return planNotFound();
    case "session_not_found":
      return sessionNotFound();
    case "session_forbidden":
      return sessionForbidden();
    case "id_not_found":
      return apiError("NOT_FOUND");
    case "conflict":
      return apiError(
        "CONFLICT",
        "This ID was already used with different input or by another caller.",
      );
    case "session_ended":
      return apiError("CONFLICT", "The Session has ended or was abandoned.");
    case "plan_closed":
      return apiError("CONFLICT", `The Plan is ${failure.planStatus} and accepts no changes.`);
    case "invalid_transition":
      return apiError("CONFLICT", `A Plan cannot move from ${failure.from} to ${failure.to}.`);
    case "unfinished_tasks":
      return apiError(
        "CONFLICT",
        `The Plan has ${failure.count} ${failure.count === 1 ? "Task" : "Tasks"} not done.`,
      );
  }
}

export type LifecycleFailure =
  | { status: "not_found" }
  | { status: "forbidden" }
  | { status: "conflict"; message: string }
  | { status: "invalid"; message: string }
  | { status: "invalid_cursor" };

export function lifecycleError(
  failure: LifecycleFailure,
  notFound: () => ORPCError<string, unknown>,
) {
  switch (failure.status) {
    case "not_found":
      return notFound();
    case "forbidden":
      return sessionForbidden();
    case "conflict":
      return apiError("CONFLICT", failure.message);
    case "invalid":
      return apiError("BAD_REQUEST", failure.message);
    case "invalid_cursor":
      return invalidCursor();
  }
}
