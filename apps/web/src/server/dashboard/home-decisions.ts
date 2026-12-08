import { planKey, type Transaction } from "@hivemind/db";
import { agentSession, event, plan } from "@hivemind/db/schema";
import { and, desc, eq, inArray, or, type SQL, sql } from "drizzle-orm";
import { projectEvent } from "../event-projection";
import { loadHomeNames } from "./home-attribution";
import type { HomeDecision } from "./home-types";
import { likePattern } from "./like-pattern";
import type { Attribution } from "./queries";

export interface HomeDecisionsInput {
  projects: { id: string; name: string }[];
  q: string;
  limit: number;
}

const DECISION_TYPE = "plan.decision_recorded";

export const DECISION_BATCH_SIZE = 50;

export const DECISION_MAX_BATCHES = 4;

function queryCondition(q: string, projects: HomeDecisionsInput["projects"]): SQL | undefined {
  if (q === "") return undefined;
  const pattern = likePattern(q);
  const needle = q.toLowerCase();
  const namedIds = projects
    .filter((project) => project.name.toLowerCase().includes(needle))
    .map((project) => project.id);
  return or(
    sql`${event.payload} ->> 'text' ilike ${pattern} escape '\\'`,
    sql`concat('PLAN-', ${plan.number}) ilike ${pattern} escape '\\'`,
    sql`${agentSession.agent} ilike ${pattern} escape '\\'`,
    namedIds.length > 0 ? inArray(event.projectId, namedIds) : undefined,
  );
}

export async function loadRecentDecisions(
  tx: Transaction,
  input: HomeDecisionsInput,
): Promise<HomeDecision[]> {
  if (input.projects.length === 0 || input.limit <= 0) return [];
  const projectNames = new Map(input.projects.map((project) => [project.id, project.name]));
  const filter = queryCondition(input.q.trim(), input.projects);

  const batchSize = Math.max(input.limit, DECISION_BATCH_SIZE);
  const read = (after: { effectiveAt: string; seq: string } | null) =>
    tx
      .select({
        row: event,
        position: sql<string>`${event.effectiveAt}::text`,
        planNumber: plan.number,
        agent: agentSession.agent,
      })
      .from(event)
      .innerJoin(plan, and(eq(plan.id, event.planId), eq(plan.projectId, event.projectId)))
      .leftJoin(
        agentSession,
        and(eq(agentSession.id, event.actorSessionId), eq(agentSession.projectId, event.projectId)),
      )
      .where(
        and(
          inArray(event.projectId, [...projectNames.keys()]),
          eq(event.type, DECISION_TYPE),
          filter,
          after
            ? sql`(${event.effectiveAt}, ${event.seq}) < (${after.effectiveAt}::timestamptz, ${after.seq}::bigint)`
            : undefined,
        ),
      )
      .orderBy(desc(event.effectiveAt), desc(event.seq))
      .limit(batchSize);

  const found: { decision: Omit<HomeDecision, "actor">; row: typeof event.$inferSelect }[] = [];
  let after: { effectiveAt: string; seq: string } | null = null;
  for (let batches = 0; batches < DECISION_MAX_BATCHES && found.length < input.limit; batches++) {
    const batch = await read(after);
    for (const { row, planNumber, agent } of batch) {
      const projected = projectEvent(row);
      if (projected.type !== DECISION_TYPE) continue;
      found.push({
        row,
        decision: {
          id: projected.id,
          projectId: projected.projectId,
          projectName: projectNames.get(projected.projectId) ?? "",
          planKey: planKey(planNumber),
          text: projected.payload.text,
          actorAgent: agent,
          at: row.effectiveAt,
        },
      });
      if (found.length === input.limit) break;
    }
    const last = batch.at(-1);
    if (batch.length < batchSize || !last) break;
    after = { effectiveAt: last.position, seq: last.row.seq };
  }

  const names = await loadHomeNames(tx, {
    userIds: found.map(({ row }) => row.actorUserId),
    keys: found.map(({ row }) =>
      row.actorKeyId ? { projectId: row.projectId, keyId: row.actorKeyId } : null,
    ),
  });
  const actorOf = (row: typeof event.$inferSelect): Attribution => {
    if (row.actorKind === "project_key" && row.actorKeyId) {
      return names.key(row.projectId, row.actorKeyId);
    }
    if (row.actorKind === "user" && row.actorUserId) return names.user(row.actorUserId);
    return { kind: "system" };
  };
  return found.map(({ decision, row }) => ({ ...decision, actor: actorOf(row) }));
}
