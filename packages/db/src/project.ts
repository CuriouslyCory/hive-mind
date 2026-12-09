import { and, eq } from "drizzle-orm";
import type { Db } from "./index.ts";
import { type Project, project } from "./schema/project.ts";

export type DbOrTransaction = Db | Parameters<Parameters<Db["transaction"]>[0]>[0];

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
