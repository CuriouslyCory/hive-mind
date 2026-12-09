import { API_ERRORS, type ApiErrorCode } from "@hivemind/contract";
import type { Db, DbOrTransaction } from "@hivemind/db";
import { member, project } from "@hivemind/db/schema";
import { ORPCError } from "@orpc/server";
import { and, eq } from "drizzle-orm";
import type { ApiPrincipal, ProjectKeyPrincipal, UserPrincipal } from "./principal";

export const KEY_MANAGER_ROLE = "owner";

export function apiError(code: ApiErrorCode, message?: string): ORPCError<ApiErrorCode, undefined> {
  return new ORPCError(code, {
    defined: true,
    status: API_ERRORS[code].status,
    message: message ?? API_ERRORS[code].message,
  });
}

export function requireUser(principal: ApiPrincipal): UserPrincipal {
  if (principal.kind !== "user") {
    throw apiError("FORBIDDEN", "Project keys cannot perform this operation.");
  }
  return principal;
}

export async function membershipRole(
  db: Db,
  userId: string,
  organizationId: string,
): Promise<string | null> {
  const [row] = await db
    .select({ role: member.role })
    .from(member)
    .where(and(eq(member.userId, userId), eq(member.organizationId, organizationId)))
    .limit(1);
  return row?.role ?? null;
}

export async function requireMembership(
  db: Db,
  user: UserPrincipal,
  organizationId: string,
): Promise<string> {
  const role = await membershipRole(db, user.user.id, organizationId);
  if (role === null) throw apiError("NOT_FOUND", "Organization not found.");
  return role;
}

type ProjectRow = typeof project.$inferSelect;

export async function requireReadableProject(
  db: DbOrTransaction,
  principal: ApiPrincipal,
  projectId: string,
): Promise<ProjectRow> {
  if (principal.kind === "projectKey") return requireBoundProject(db, principal, projectId);
  const [row] = await db
    .select({ project })
    .from(project)
    .innerJoin(
      member,
      and(eq(member.organizationId, project.organizationId), eq(member.userId, principal.user.id)),
    )
    .where(eq(project.id, projectId))
    .limit(1);
  if (!row) throw projectNotFound();
  return row.project;
}

export async function requireKeyManager(
  db: Db,
  principal: ApiPrincipal,
  projectId: string,
): Promise<{ user: UserPrincipal; project: ProjectRow }> {
  const user = requireUser(principal);
  const [row] = await db
    .select({ project, role: member.role })
    .from(project)
    .innerJoin(
      member,
      and(eq(member.organizationId, project.organizationId), eq(member.userId, user.user.id)),
    )
    .where(eq(project.id, projectId))
    .limit(1);
  if (!row) throw projectNotFound();
  if (row.role !== KEY_MANAGER_ROLE) {
    throw apiError("FORBIDDEN", "Only organization owners can manage Project keys.");
  }
  return { user, project: row.project };
}

async function requireBoundProject(
  db: DbOrTransaction,
  key: ProjectKeyPrincipal,
  projectId: string,
): Promise<ProjectRow> {
  if (projectId !== key.projectId) throw projectNotFound();
  const [row] = await db
    .select()
    .from(project)
    .where(and(eq(project.id, projectId), eq(project.organizationId, key.organizationId)))
    .limit(1);
  if (!row) throw projectNotFound();
  return row;
}

export function projectNotFound() {
  return apiError("NOT_FOUND", "Project not found.");
}
