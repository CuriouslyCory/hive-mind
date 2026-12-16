import { and, eq, exists, notExists, or, type SQL, sql } from "drizzle-orm";
import type { Db } from "./index.ts";
import { account, member } from "./schema/auth.ts";
import { type Project, project, projectAccess } from "./schema/project.ts";

export type DbOrTransaction = Db | Parameters<Parameters<Db["transaction"]>[0]>[0];

export function readableBy(db: DbOrTransaction, userId: string): SQL {
  const policy = db
    .select({ id: projectAccess.projectId })
    .from(projectAccess)
    .where(eq(projectAccess.projectId, project.id));
  const membership = db
    .select({ id: member.id })
    .from(member)
    .where(
      and(
        eq(member.organizationId, project.organizationId),
        eq(member.userId, userId),
        or(eq(member.role, "owner"), notExists(policy)),
      ),
    );
  const grant = db
    .select({ id: account.id })
    .from(projectAccess)
    .innerJoin(account, and(eq(account.providerId, "github"), eq(account.userId, userId)))
    .where(
      and(
        eq(projectAccess.projectId, project.id),
        sql`${projectAccess.expiresAt} > statement_timestamp()`,
        sql`${account.accountId} = any(${projectAccess.grantedIds})`,
      ),
    );
  return sql`(${exists(membership)} or ${exists(grant)})`;
}

export interface ProjectInput {
  organizationId: string;
  slug: string;
  name: string;
  repoUrl: string | null;
}

export type CreateOrReuseProjectResult =
  | { status: "created"; project: Project }
  | { status: "existing"; project: Project }
  | { status: "conflict"; project: Project };

export async function createOrReuseProject(
  db: DbOrTransaction,
  input: ProjectInput,
): Promise<CreateOrReuseProjectResult> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const [created] = await db
      .insert(project)
      .values(input)
      .onConflictDoNothing({ target: [project.organizationId, project.slug] })
      .returning();
    if (created) return { status: "created", project: created };

    const [existing] = await db
      .select()
      .from(project)
      .where(and(eq(project.organizationId, input.organizationId), eq(project.slug, input.slug)))
      .limit(1);
    if (!existing) continue;
    const equivalent = existing.name === input.name && existing.repoUrl === input.repoUrl;
    return { status: equivalent ? "existing" : "conflict", project: existing };
  }
  throw new Error(
    `Project ${input.slug} in organization ${input.organizationId} was deleted while being created.`,
  );
}
