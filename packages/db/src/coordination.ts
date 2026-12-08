import { and, eq, sql } from "drizzle-orm";
import type { Db } from "./index.ts";
import type { Principal } from "./principal.ts";
import { apikey, member } from "./schema/auth.ts";
import { project } from "./schema/project.ts";
import { projectApiKey } from "./schema/project-api-key.ts";

export type Transaction = Parameters<Parameters<Db["transaction"]>[0]>[0];

export const COORDINATION_LOCK_NAMESPACE = 0x484d3243;

export interface CoordinationContext {
  tx: Transaction;
  now: Date;
}

const lockStatement = (projectId: string) =>
  sql`select pg_advisory_xact_lock(${COORDINATION_LOCK_NAMESPACE}::int4, hashtext(${projectId}::uuid::text))`;

const tryLockStatement = (projectId: string) =>
  sql`select pg_try_advisory_xact_lock(${COORDINATION_LOCK_NAMESPACE}::int4, hashtext(${projectId}::uuid::text)) as acquired`;

export const clockMillisSql = sql`floor(extract(epoch from clock_timestamp()) * 1000)::bigint`;

export function dateFromMillis(value: string | undefined): Date {
  const ms = Number(value);
  if (!Number.isSafeInteger(ms)) throw new Error("clock_timestamp() returned no time.");
  return new Date(ms);
}

async function readNow(tx: Transaction): Promise<Date> {
  const result = await tx.execute<{ ms: string }>(sql`select ${clockMillisSql} as ms`);
  return dateFromMillis(result.rows[0]?.ms);
}

export async function withCoordinationLock<T>(
  db: Db,
  projectId: string,
  fn: (context: CoordinationContext) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(lockStatement(projectId));
    const now = await readNow(tx);
    return fn({ tx, now });
  });
}

export class ProjectAccessLostError extends Error {
  constructor(readonly reason: "key_unusable" | "no_access") {
    super(`The caller lost access to the Project (${reason}).`);
    this.name = "ProjectAccessLostError";
  }
}

export async function recheckProjectAccess(
  tx: Transaction,
  projectId: string,
  principal: Principal,
  now: Date,
): Promise<void> {
  if (principal.kind === "user") {
    const [row] = await tx
      .select({ id: member.id })
      .from(project)
      .innerJoin(
        member,
        and(eq(member.organizationId, project.organizationId), eq(member.userId, principal.userId)),
      )
      .where(eq(project.id, projectId))
      .limit(1);
    if (!row) throw new ProjectAccessLostError("no_access");
    return;
  }
  const [key] = await tx
    .select({
      enabled: apikey.enabled,
      expiresAt: apikey.expiresAt,
      projectId: projectApiKey.projectId,
    })
    .from(apikey)
    .innerJoin(
      projectApiKey,
      and(eq(projectApiKey.keyId, apikey.id), eq(projectApiKey.organizationId, apikey.referenceId)),
    )
    .where(eq(apikey.id, principal.keyId))
    .limit(1);
  if (!key?.enabled || (key.expiresAt !== null && key.expiresAt <= now)) {
    throw new ProjectAccessLostError("key_unusable");
  }
  if (key.projectId !== projectId) throw new ProjectAccessLostError("no_access");
}

export async function withAuthorizedCoordinationLock<T>(
  db: Db,
  access: { projectId: string; principal: Principal },
  fn: (context: CoordinationContext) => Promise<T>,
): Promise<T> {
  const { projectId, principal } = access;
  return withCoordinationLock(db, projectId, async (context) => {
    await recheckProjectAccess(context.tx, projectId, principal, context.now);
    return fn(context);
  });
}

export async function withCoordinationRead<T>(
  db: Db,
  fn: (context: CoordinationContext) => Promise<T>,
): Promise<T> {
  return withReadSnapshot(db, async (tx) => fn({ tx, now: await readNow(tx) }));
}

export async function withReadSnapshot<T>(db: Db, fn: (tx: Transaction) => Promise<T>): Promise<T> {
  return db.transaction(fn, { isolationLevel: "repeatable read", accessMode: "read only" });
}

export type TryCoordinationLockResult<T> = { acquired: true; result: T } | { acquired: false };

export async function tryWithCoordinationLock<T>(
  db: Db,
  projectId: string,
  fn: (context: CoordinationContext) => Promise<T>,
): Promise<TryCoordinationLockResult<T>> {
  return db.transaction(async (tx) => {
    const lock = await tx.execute<{ acquired: boolean }>(tryLockStatement(projectId));
    if (lock.rows[0]?.acquired !== true) return { acquired: false };
    const now = await readNow(tx);
    return { acquired: true, result: await fn({ tx, now }) };
  });
}

export async function allocatePlanNumber(tx: Transaction, projectId: string): Promise<number> {
  const result = await tx.execute<{ number: number }>(sql`
    update project set next_plan_number = next_plan_number + 1
    where id = ${projectId}
    returning next_plan_number - 1 as number
  `);
  const number = result.rows[0]?.number;
  if (number === undefined) throw new Error(`Project ${projectId} does not exist.`);
  return number;
}
