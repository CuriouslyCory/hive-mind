import { randomUUID } from "node:crypto";
import { idSchema } from "@hivemind/contract";
import {
  type Db,
  type DbOrTransaction,
  tryWithCoordinationLock,
  withCoordinationLock,
} from "@hivemind/db";
import { type GithubCollaborator, member, project, projectAccess } from "@hivemind/db/schema";
import { and, asc, eq, lt, sql } from "drizzle-orm";
import { z } from "zod";
import { githubRepository, readCollaborators } from "../github-collaborators";

const MINUTE = 60_000;
const DENIED = {
  ok: false,
  message: "Only a Hive Mind organization owner can manage Project access.",
} as const;
const UNAVAILABLE = {
  ok: false,
  message:
    "Could not verify collaborators. Authorize GitHub access and check that you administer this repository.",
} as const;
const STALE = {
  ok: false,
  message: "Project access or collaborators changed. Reload and try again.",
} as const;

export async function ownerSettings(db: DbOrTransaction, userId: string, projectId: string) {
  const [row] = await db
    .select({ repoUrl: project.repoUrl, policy: projectAccess })
    .from(project)
    .innerJoin(
      member,
      and(
        eq(member.organizationId, project.organizationId),
        eq(member.userId, userId),
        eq(member.role, "owner"),
      ),
    )
    .leftJoin(projectAccess, eq(projectAccess.projectId, project.id))
    .where(eq(project.id, projectId));
  if (!row) return null;
  const { policy } = row;
  return {
    repository: githubRepository(row.repoUrl),
    repositoryId: policy?.repositoryId ?? null,
    revision: policy?.revision ?? null,
    mode: !policy
      ? ("organization" as const)
      : policy.selected === null
        ? ("all" as const)
        : ("selected" as const),
    selected: policy?.selected ?? [],
    inactiveIds:
      policy?.selected
        ?.filter((person) => !policy.grantedIds.includes(person.id))
        .map((person) => person.id) ?? [],
    expiresAt: policy?.expiresAt ?? null,
  };
}

export type AccessSettings = NonNullable<Awaited<ReturnType<typeof ownerSettings>>>;

export async function listCollaborators(db: Db, userId: string, projectId: string) {
  if (!idSchema.safeParse(projectId).success) return DENIED;
  const settings = await ownerSettings(db, userId, projectId);
  if (!settings) return DENIED;
  return verifyCollaborators(db, userId, settings);
}

async function verifyCollaborators(db: Db, userId: string, settings: AccessSettings) {
  if (!settings.repository) return UNAVAILABLE;
  try {
    const result = await readCollaborators(db, userId, settings.repository);
    if (settings.repositoryId && settings.repositoryId !== result.id) return STALE;
    return { ok: true, ...result } as const;
  } catch {
    return UNAVAILABLE;
  }
}

const inputSchema = z.strictObject({
  projectId: idSchema,
  revision: idSchema.nullable(),
  mode: z.enum(["organization", "all", "selected"]),
  selectedIds: z.array(z.string().regex(/^[1-9]\d{0,19}$/)).max(1000),
});

function grants(
  collaborators: GithubCollaborator[],
  selected: GithubCollaborator[] | null,
  now: Date,
) {
  const current = new Map(collaborators.map((person) => [person.id, person]));
  return {
    selected: selected?.map((person) => current.get(person.id) ?? person) ?? null,
    grantedIds: selected
      ? selected.map((person) => person.id).filter((id) => current.has(id))
      : [...current.keys()],
    checkedAt: now,
    expiresAt: new Date(now.getTime() + 10 * MINUTE),
  };
}

export async function saveAccess(db: Db, userId: string, input: unknown) {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Invalid access settings." } as const;
  const { projectId, revision, mode, selectedIds } = parsed.data;
  const settings = await ownerSettings(db, userId, projectId);
  if (!settings) return DENIED;
  if (settings.revision !== revision) return STALE;
  let repositoryId = settings.repositoryId;
  let collaborators: GithubCollaborator[] = [];
  if (mode === "all" || (mode === "selected" && selectedIds.length)) {
    const result = await verifyCollaborators(db, userId, settings);
    if (!result.ok) return result;
    repositoryId = result.id;
    collaborators = result.collaborators;
  }
  const selected =
    mode === "all" ? null : collaborators.filter((person) => selectedIds.includes(person.id));
  if (mode === "selected" && selected?.length !== selectedIds.length) return STALE;
  return withCoordinationLock(db, projectId, async ({ tx, now }) => {
    const current = await ownerSettings(tx, userId, projectId);
    if (!current) return DENIED;
    if (current.revision !== revision || current.repository !== settings.repository) return STALE;
    if (mode === "organization") {
      await tx.delete(projectAccess).where(eq(projectAccess.projectId, projectId));
    } else {
      const values = {
        ownerId: userId,
        revision: randomUUID(),
        repositoryId,
        ...grants(collaborators, selected, now),
      };
      await tx
        .insert(projectAccess)
        .values({ projectId, ...values })
        .onConflictDoUpdate({ target: projectAccess.projectId, set: values });
    }
    return { ok: true, message: "Project access saved." } as const;
  });
}

export async function refreshProjectAccess(db: Db) {
  const due = await db
    .select()
    .from(projectAccess)
    .where(
      and(
        lt(projectAccess.checkedAt, new Date(Date.now() - 3 * MINUTE)),
        sql`(${projectAccess.selected} is null or ${projectAccess.selected} <> '[]'::jsonb)`,
      ),
    )
    .orderBy(asc(projectAccess.checkedAt))
    .limit(20);
  await Promise.all(
    due.map(async (policy) => {
      const { projectId, ownerId, revision, selected } = policy;
      const result = await listCollaborators(db, ownerId, projectId);
      await tryWithCoordinationLock(db, projectId, async ({ tx, now }) => {
        const update =
          result.ok && result.id === policy.repositoryId
            ? grants(result.collaborators, selected, now)
            : { checkedAt: now };
        await tx
          .update(projectAccess)
          .set(update)
          .where(
            and(
              eq(projectAccess.projectId, projectId),
              eq(projectAccess.revision, revision),
              eq(projectAccess.checkedAt, policy.checkedAt),
            ),
          );
      });
    }),
  );
}
