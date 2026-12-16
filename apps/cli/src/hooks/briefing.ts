import {
  availableBacklogSchema,
  SESSION_ABANDONED_AFTER_SECONDS,
  SESSION_STALE_AFTER_SECONDS,
} from "@hivemind/contract";
import type { ApiSession, HivemindApi } from "../client.ts";
import { githubOverview } from "../commands/github.ts";
import { stringifyForTerminal } from "../output.ts";
import { redact } from "../redact.ts";

export async function briefing(api: HivemindApi, projectId: string, sessionId: string) {
  const [status, project, stale] = await Promise.all([
    api.getProjectStatus(projectId, sessionId),
    api.getProjectBriefing(projectId).catch(() => null),
    api.listSessions(projectId, { status: "stale", limit: 2 }).catch(() => null),
  ]);
  const plan = project?.projectPlan;
  const active = project?.activeThreads.view;
  const queue = availableBacklogSchema.safeParse(project?.issuesBacklog.view).data;
  const entries = queue?.phases.flatMap((phase) => phase.entries) ?? [];
  const steps = entries.flatMap((entry) =>
    entry.steps.map((step) => ({ entry, step, ref: `${entry.key}/${step.key}` })),
  );
  const threads = active?.threads.items.flatMap((thread) => thread.sessions) ?? [];
  let truncated = false;
  function clip(value: string | null | undefined, limit = 100) {
    if (!value) return value;
    const safe = redact(value);
    if (safe.length <= limit) return safe;
    truncated = true;
    return `${safe.slice(0, limit - 1)}…`;
  }
  function take<T>(items: T[], limit: number) {
    if (items.length > limit) truncated = true;
    return items.slice(0, limit);
  }
  function handoff(session: ApiSession) {
    const last = Date.parse(session.lastHeartbeatAt);
    return {
      id: session.id,
      status: session.status,
      task: session.attachedTaskId,
      lastHeartbeatAt: session.lastHeartbeatAt,
      ...(session.status === "ended"
        ? { endedAt: session.endedAt }
        : {
            staleAt: new Date(last + SESSION_STALE_AFTER_SECONDS * 1000).toISOString(),
            expiresAt: new Date(last + SESSION_ABANDONED_AFTER_SECONDS * 1000).toISOString(),
          }),
      checkpoint: clip(session.checkpoint, 360),
      checkpointAt: session.checkpointAt,
      activityCount: session.activityCount,
      gitCommit: session.gitCommit,
      summary: clip(session.summary, 420) ?? "unknown",
    };
  }
  const pinned = await Promise.all(
    take(project?.pinned.items ?? [], 3).map(async (pad) => {
      const notes = await api
        .listScratchpadNotes(projectId, pad.key, { limit: 1 })
        .catch(() => null);
      if (notes?.nextCursor) truncated = true;
      return {
        key: pad.key,
        title: clip(pad.title),
        body: clip(pad.body, 160),
        latestNote: clip(notes?.items[0]?.text, 180),
        notesAvailable: !!notes,
      };
    }),
  );
  const github = queue && githubOverview(queue);
  if (
    queue &&
    ((queue.github?.changes.length ?? 0) > 5 ||
      (queue.refresh?.actionable.length ?? 0) > 5 ||
      entries.filter((e) => e.github?.review).length > 5)
  )
    truncated = true;
  const complete = {
    activePlans: status.complete.activePlans,
    liveSessions: status.complete.liveSessions,
    myClaims: status.complete.myClaims,
    recentTerminalSessions: status.complete.recentTerminalSessions,
    overlaps: status.complete.overlaps,
    stale: !!stale && !stale.nextCursor,
    project: !!project,
    backlog: !!queue,
    pinned: project?.pinned.complete ?? false,
    threads: active?.threads.complete ?? false,
    handoffs: active?.handoffs.complete ?? false,
    decisions: plan?.view.decisions.complete ?? false,
    blockers: plan?.view.blockers.complete ?? false,
  };
  const overview = {
    untrusted: true,
    details: "hivemind briefing",
    asOf: project?.asOf,
    complete,
    goal: clip(plan?.scratchpad.body, 280),
    overlaps: take(status.overlaps, 3).map(
      ({ sessionId, otherSessionId, kind, scope, otherScope }) => ({
        sessionId,
        otherSessionId,
        kind,
        scope: clip(scope.value),
        otherScope: clip(otherScope.value),
      }),
    ),
    liveSessions: take(status.liveSessions, 5).map(
      ({ session, claimCount, touchedScopeCount, declaredScopes }) => {
        const claims = threads.find((t) => t.session.id === session.id)?.claims;
        return {
          id: session.id,
          agent: clip(session.agent),
          status: session.status,
          intent: clip(session.intent),
          task: session.attachedTaskId,
          plan: session.attachedPlanKey,
          lastHeartbeatAt: session.lastHeartbeatAt,
          claimCount,
          claimsComplete: !!claims?.complete && claims.items.length <= 3,
          claims: take(claims?.items ?? [], 3).map((t) => t.id),
          touchedScopeCount,
          declaredScopes: take(declaredScopes, 2).map((scope) => clip(scope.value)),
          checkpoint: clip(session.checkpoint, 220),
          activityCount: session.activityCount,
          gitCommit: session.gitCommit,
        };
      },
    ),
    myClaims: take(status.myClaims, 5).map(({ id, status }) => ({ id, status })),
    recentTerminalSessions: take(status.recentTerminalSessions, 2).map(({ id, status }) => ({
      id,
      status,
    })),
    stale: stale?.items.map(handoff) ?? [],
    handoffs: take(active?.handoffs.items ?? [], 2).map(handoff),
    gates: take(
      steps.filter(({ step }) => step.gate && !step.resolution && step.status !== "done"),
      3,
    ).map(({ ref, step }) => ({ ref, kind: step.gate?.kind, reason: clip(step.gate?.reason) })),
    steps: take(steps, 6).map(({ ref, step, entry }) => {
      const age = entry.source
        ? Date.parse(queue?.asOf ?? "") - Date.parse(entry.source.checkedAt)
        : 0;
      return {
        ref,
        issue: entry.source?.number,
        state: entry.source?.state,
        stale: age < 0 || age >= 86400000,
        status: step.status,
        ready: step.ready,
        waiting: clip(step.waiting),
        holder: step.claim?.sessionId,
        until: step.claim?.leaseExpiresAt,
        evidence: clip(step.evidence.at(-1), 160),
      };
    }),
    blockers: take(plan?.view.blockers.items ?? [], 3).map((t) => ({
      task: t.id,
      reason: clip(t.blockedReason),
    })),
    decisions: take(plan?.view.decisions.items ?? [], 3).map((d) => ({
      plan: d.planKey,
      text: clip(d.text, 160),
    })),
    activePlans: take(status.activePlans, 3).map(({ key, title }) => ({ key, title: clip(title) })),
    pinned,
    github: github && {
      ...github,
      changes: github.changes.map((c) => ({ ...c, reason: clip(c.reason) })),
    },
    truncated: false,
  };
  const sections = [
    overview.recentTerminalSessions,
    overview.github?.changes ?? [],
    overview.activePlans,
    overview.steps,
    overview.liveSessions,
    overview.handoffs,
    overview.stale,
    overview.decisions,
    overview.pinned,
    overview.gates,
    overview.overlaps,
    overview.blockers,
    overview.myClaims,
  ];
  for (const min of [1, 0]) {
    for (const section of sections) {
      while (section.length > min && stringifyForTerminal(overview).length > 5500) {
        section.pop();
        truncated = true;
      }
    }
  }
  overview.truncated = truncated;
  return overview;
}
