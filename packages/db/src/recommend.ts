import { and, eq, inArray } from "drizzle-orm";
import { type BacklogView, readBacklog } from "./backlog-read.ts";
import { type CoordinationContext, withCoordinationRead } from "./coordination.ts";
import { githubWaiting } from "./github.ts";
import type { Db } from "./index.ts";
import { agentSession } from "./schema/coordination.ts";
import { ScopeMatchContext, type ScopeValue } from "./scope.ts";
import { isScopeComplete, readLiveScopes } from "./scope-store.ts";

type Entry = BacklogView["phases"][number]["entries"][number];
type Step = Entry["steps"][number];
type Candidate = { ref: string; phase: string; entry: Entry; step: Step; priority: number };
type Obstacle = { reason: string; nextCheck: string };
type Comparison = ScopeValue & { against: string };
const FRESH_MS = 24 * 60 * 60 * 1000;

function obstacle({ step, ref, entry }: Candidate, items: Candidate[]): Obstacle {
  if (step.status === "done")
    return { reason: "Task done", nextCheck: "Add follow-up work if needed." };
  if (step.planStatus !== "active")
    return {
      reason: `Plan is ${step.planStatus}`,
      nextCheck:
        step.planStatus === "abandoned"
          ? "Check for a replacement Plan."
          : "Check when the Plan becomes active.",
    };
  const waiting = githubWaiting(entry);
  if (waiting)
    return {
      reason: waiting,
      nextCheck: entry.github?.review
        ? "Compare the issue and Plan before a User acknowledges the GitHub review."
        : "Check the GitHub blockers and refresh the backlog.",
    };
  const pending = step.requires?.find(
    (required) => items.find((item) => item.ref === required)?.step.status !== "done",
  );
  if (pending)
    return {
      reason: `Waiting for ${pending}`,
      nextCheck: "Check that the prerequisite Task is done.",
    };
  if (step.gate && !step.resolution)
    return {
      reason: `${step.gate.kind}: ${step.gate.reason}`,
      nextCheck: `Check for a User resolution with evidence on ${ref}.`,
    };
  if (step.status === "blocked")
    return {
      reason: `Task blocked: ${step.blockedReason}`,
      nextCheck: "Check with the holder before explicitly resuming the blocked Task.",
    };
  if (step.claim)
    return {
      reason: `Claimed by ${step.claim.sessionId}`,
      nextCheck: `Check for release or lease renewal at ${step.claim.leaseExpiresAt}.`,
    };
  throw new Error("Missing backlog waiting reason");
}

function compareScopes(
  matcher: ScopeMatchContext,
  step: Step,
  others: Comparison[],
  coverage: string[],
) {
  const gaps = [...coverage];
  if (!step.scopes?.length) gaps.push("No expected Scopes");
  for (const pattern of step.scopes ?? []) {
    for (const other of others) {
      const result = matcher.compare({ source: "declared", value: pattern }, other);
      if (result.status === "overlap")
        return { gaps, overlap: { pattern, ...other, witness: result.witness } };
      if (result.status === "unknown") {
        if (!gaps.includes(result.reason)) gaps.push(result.reason);
        if (result.reason === "comparison_budget_exhausted") return { gaps, overlap: null };
      }
    }
  }
  return { gaps, overlap: null };
}

function external(entry: Entry, now: Date) {
  if (!entry.source) return "local";
  const age = now.getTime() - Date.parse(entry.source.checkedAt);
  return age < 0 || age >= FRESH_MS ? "stale" : "fresh";
}

type Ranked = Candidate & {
  scope: ReturnType<typeof compareScopes>;
  external: ReturnType<typeof external>;
};
function scopeRisk(item: Ranked) {
  if (item.scope.overlap) return 3;
  if (!item.step.scopes?.length) return 2;
  return item.scope.gaps.length ? 1 : 0;
}

function comparePriority(a: Ranked, b: Ranked) {
  return (
    scopeRisk(a) - scopeRisk(b) ||
    Number(a.external === "stale") - Number(b.external === "stale") ||
    Number(a.entry.source?.state === "closed") - Number(b.entry.source?.state === "closed") ||
    a.priority - b.priority
  );
}

function deferred(item: Ranked): Obstacle {
  const overlap = item.scope.overlap;
  if (overlap)
    return {
      reason: `Scope overlap with ${overlap.against} (${overlap.source} ${overlap.value})`,
      nextCheck: "Coordinate before picking this step.",
    };
  if (item.external === "stale")
    return { reason: "Stale GitHub observation", nextCheck: "Refresh the linked issue." };
  if (item.entry.source?.state === "closed")
    return {
      reason: "Linked issue closed",
      nextCheck: "Confirm remaining work against the issue.",
    };
  if (item.scope.gaps.length)
    return { reason: item.scope.gaps.join(", "), nextCheck: "Check intended and live Scopes." };
  return {
    reason: "Lower queue priority",
    nextCheck: "Check again after higher picks are claimed.",
  };
}

export function candidates(view: BacklogView) {
  const items: Candidate[] = [];
  for (const phase of view.phases)
    for (const entry of phase.entries)
      for (const step of entry.steps) {
        items.push({
          ref: `${entry.key}/${step.key}`,
          phase: phase.key,
          entry,
          step,
          priority: items.length + 1,
        });
      }
  return items;
}

async function rankCandidates(
  context: CoordinationContext,
  projectId: string,
  pending: Candidate[],
  limit: number,
  exclude?: string,
) {
  if (!pending.length) return { selected: [], assessed: new Map<string, Ranked>() };
  const { rows, sessions, capped } = await readLiveScopes(context, projectId, 50, exclude);
  const others: Comparison[] = rows.map(({ sessionId, source, value }) => ({
    against: sessionId,
    source,
    value,
  }));
  const coverage: string[] = [];
  if (capped) coverage.push("Only the first 50 live Sessions checked");
  const incomplete = sessions.filter((s) => !isScopeComplete(s));
  if (incomplete.length)
    coverage.push(
      `Incomplete Scope coverage for ${incomplete.length} Session(s), including ${incomplete[0]?.id}`,
    );
  const matcher = new ScopeMatchContext();
  const selected: Ranked[] = [];
  const assessed = new Map<string, Ranked>();
  function assess(item: Candidate): Ranked {
    return {
      ...item,
      external: external(item.entry, context.now),
      scope: compareScopes(matcher, item.step, others, coverage),
    };
  }
  while (pending.length && selected.length < limit) {
    const best = pending.map(assess).sort(comparePriority)[0];
    if (!best) break;
    selected.push(best);
    pending = pending.filter((item) => item.ref !== best.ref);
    if (!best.step.scopes?.length) coverage.push(`No expected Scopes for ${best.ref}`);
    for (const value of best.step.scopes ?? [])
      others.push({ source: "declared", value, against: best.ref });
  }
  for (const item of pending) assessed.set(item.ref, assess(item));
  return { selected, assessed };
}

export async function rankWork(
  context: CoordinationContext,
  projectId: string,
  items: Candidate[],
  limit: number,
  exclude?: string,
  target?: string,
) {
  const considered = target === undefined ? items : items.filter((item) => item.ref === target);
  const pending = considered.filter((item) => item.step.ready);
  const { selected, assessed } = await rankCandidates(context, projectId, pending, limit, exclude);
  const skipped = considered
    .filter((item) => !selected.some((pick) => pick.ref === item.ref))
    .map((item) => {
      const ranked = assessed.get(item.ref);
      const why = ranked ? deferred(ranked) : obstacle(item, items);
      return { ref: item.ref, priority: item.priority, ...why };
    });
  const first = considered.find((item) => item.step.status !== "done");
  let noWork: Obstacle | null = null;
  if (!selected.length) {
    if (first) {
      const why = obstacle(first, items);
      noWork = { reason: `${first.ref}: ${why.reason}`, nextCheck: why.nextCheck };
    } else {
      noWork = {
        reason: considered.length ? "All steps are done." : "Backlog is empty.",
        nextCheck: "Check for new entries or append a follow-up step.",
      };
    }
  }
  const recommendations = await briefs(context, projectId, items, selected);
  return { recommendations, skipped, noWork };
}

export async function replayBrief(
  context: CoordinationContext,
  projectId: string,
  sessionId: string,
  items: Candidate[],
  original: Candidate,
) {
  const { selected } = await rankCandidates(context, projectId, [original], 1, sessionId);
  const [brief] = await briefs(context, projectId, items, selected);
  if (!brief) throw new Error("Missing pickup brief");
  return brief;
}

async function briefs(
  { tx }: CoordinationContext,
  projectId: string,
  items: Candidate[],
  selected: Ranked[],
) {
  const ids = selected.flatMap((item) =>
    item.step.recovery ? [item.step.recovery.sessionId] : [],
  );
  const previous = ids.length
    ? await tx
        .select({ id: agentSession.id, summary: agentSession.summary, intent: agentSession.intent })
        .from(agentSession)
        .where(and(eq(agentSession.projectId, projectId), inArray(agentSession.id, ids)))
    : [];
  return selected.map(({ entry, ...item }) => {
    const last = previous.find((row) => row.id === item.step.recovery?.sessionId);
    const { steps, ...details } = entry;
    return {
      ...item,
      entry: details,
      handoff: last ? { intent: last.intent, summary: last.summary } : null,
      prerequisites: (item.step.requires ?? []).map((ref) => ({
        ref,
        evidence: items.find((i) => i.ref === ref)?.step.evidence ?? [],
      })),
    };
  });
}

export async function readRecommendations(
  context: CoordinationContext,
  projectId: string,
  limit = 3,
) {
  const view = await readBacklog(context, projectId);
  return {
    asOf: view.asOf,
    revision: view.revision,
    ...(await rankWork(context, projectId, candidates(view), limit)),
  };
}

export type Recommendations = Awaited<ReturnType<typeof readRecommendations>>;

export function recommendWork(db: Db, projectId: string, limit = 3) {
  return withCoordinationRead(db, (context) => readRecommendations(context, projectId, limit));
}
