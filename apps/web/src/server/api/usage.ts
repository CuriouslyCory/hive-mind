import { samePrincipal, sessionOwner } from "@hivemind/db";
import { agentSession, tokenUsage } from "@hivemind/db/schema";
import { and, count, eq, gte, lt, sql, sum } from "drizzle-orm";
import { apiError } from "./authorize";
import { authorizeProject, sessionForbidden, sessionNotFound } from "./coordination-auth";
import { api } from "./implementer";

export const recordUsage = api.projects.usage.record.handler(
  async ({ input, context: { db, principal } }) => {
    const { id, ...measurement } = input;
    const access = await authorizeProject(db, principal, id, ["session:write"]);
    if (input.sessionId) {
      const [owner] = await db
        .select({
          ownerKind: agentSession.ownerKind,
          userId: agentSession.userId,
          keyId: agentSession.keyId,
        })
        .from(agentSession)
        .where(and(eq(agentSession.projectId, id), eq(agentSession.id, input.sessionId)));
      if (!owner) throw sessionNotFound();
      if (!samePrincipal(sessionOwner(owner), access.principal)) throw sessionForbidden();
    }
    if (input.avoided && (input.source !== "checkpoint" || !input.sessionId)) {
      throw apiError("BAD_REQUEST", "Report avoided work with a Session checkpoint.");
    }
    const inserted = await db
      .insert(tokenUsage)
      .values({ projectId: id, ...measurement })
      .onConflictDoNothing()
      .returning({ id: tokenUsage.measurementId });
    return { recorded: inserted.length === 1 };
  },
);

export const usageReport = api.projects.usage.report.handler(
  async ({ input, context: { db, principal } }) => {
    const { id, sessionId, since, until } = input;
    await authorizeProject(db, principal, id, ["project:read", "session:read"]);
    if (since && until && Date.parse(since) >= Date.parse(until)) {
      throw apiError("BAD_REQUEST", "The start must precede the end.");
    }
    const rows = await db
      .select({
        source: tokenUsage.source,
        encoding: tokenUsage.encoding,
        measurements: count(),
        contextTokens: sum(tokenUsage.contextTokens).mapWith(Number),
        reportTokens: sum(tokenUsage.reportTokens).mapWith(Number),
        overlaps: sum(tokenUsage.overlaps).mapWith(Number),
        heldSteps: sum(tokenUsage.heldSteps).mapWith(Number),
        handoffs: sum(tokenUsage.handoffs).mapWith(Number),
        reportedConflictsAvoided:
          sql`count(*) filter (where ${tokenUsage.avoided} = 'conflict')`.mapWith(Number),
        reportedDuplicatesAvoided:
          sql`count(*) filter (where ${tokenUsage.avoided} = 'duplicate-work')`.mapWith(Number),
        reportedExplorationsAvoided:
          sql`count(*) filter (where ${tokenUsage.avoided} = 'exploration')`.mapWith(Number),
      })
      .from(tokenUsage)
      .where(
        and(
          eq(tokenUsage.projectId, id),
          sessionId ? eq(tokenUsage.sessionId, sessionId) : undefined,
          since ? gte(tokenUsage.createdAt, new Date(since)) : undefined,
          until ? lt(tokenUsage.createdAt, new Date(until)) : undefined,
        ),
      )
      .groupBy(tokenUsage.source, tokenUsage.encoding)
      .orderBy(tokenUsage.source, tokenUsage.encoding);
    return { projectId: id, rows };
  },
);
