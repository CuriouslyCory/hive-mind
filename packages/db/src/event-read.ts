import { and, desc, eq, or, type SQL, sql } from "drizzle-orm";
import type { Transaction } from "./coordination.ts";
import type { Db } from "./index.ts";
import { agentSession } from "./schema/coordination.ts";
import { type Event, event } from "./schema/event.ts";

export type EventFilter =
  | { kind: "project" }
  | { kind: "plan"; planId: string }
  | { kind: "session"; sessionId: string };

const DECIMAL = /^(?:0|[1-9][0-9]{0,18})$/;
export const MAX_BIGINT = 9_223_372_036_854_775_807n;

export function isSeq(value: string): boolean {
  return DECIMAL.test(value) && BigInt(value) <= MAX_BIGINT;
}

export async function listEvents(
  db: Db | Transaction,
  input: { projectId: string; filter: EventFilter; limit: number; beforeSeq?: string },
): Promise<{ items: Event[]; hasMore: boolean }> {
  const conditions: SQL[] = [eq(event.projectId, input.projectId)];
  const { filter } = input;
  if (filter.kind === "plan") conditions.push(eq(event.planId, filter.planId));
  if (filter.kind === "session") {
    conditions.push(
      or(eq(event.actorSessionId, filter.sessionId), eq(event.sessionId, filter.sessionId)) as SQL,
    );
  }
  if (input.beforeSeq !== undefined) {
    if (!isSeq(input.beforeSeq)) throw new Error("beforeSeq must be a decimal bigint.");
    conditions.push(sql`${event.seq} < ${input.beforeSeq}::bigint`);
  }
  const rows = await db
    .select()
    .from(event)
    .where(and(...conditions))
    .orderBy(desc(event.seq))
    .limit(input.limit + 1);
  return { items: rows.slice(0, input.limit), hasMore: rows.length > input.limit };
}

export async function projectHasSession(
  db: Db,
  projectId: string,
  sessionId: string,
): Promise<boolean> {
  const [row] = await db
    .select({ id: agentSession.id })
    .from(agentSession)
    .where(and(eq(agentSession.id, sessionId), eq(agentSession.projectId, projectId)))
    .limit(1);
  return row !== undefined;
}
