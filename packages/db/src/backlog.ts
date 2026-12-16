import { randomUUID } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import {
  completedRequirements,
  entriesOf,
  prerequisite,
  revisionOf,
  stepIndex,
} from "./backlog-read.ts";
import { type CoordinationContext, withAuthorizedCoordinationLock } from "./coordination.ts";
import { encodedJsonBytes, insertEvent } from "./event.ts";
import { canonicalJson, creationFingerprint, sha256Hex } from "./fingerprint.ts";
import { type GithubChange, prioritize, reconcileGithub, refreshStatus } from "./github.ts";
import type { Db } from "./index.ts";
import {
  actorOf,
  checkActorSession,
  insertPlan,
  insertTask,
  isTerminalPlanStatus,
  loadTaskView,
  type PlanWriter,
  planKey,
  resolvePlan,
} from "./plan.ts";
import {
  type Backlog,
  type BacklogEntry,
  type BacklogStep,
  backlogRevision,
  type IssueSource,
  type StepSpec,
} from "./schema/backlog.ts";
import { type Plan, task } from "./schema/coordination.ts";
import { event } from "./schema/event.ts";

type StepInput = StepSpec & { taskId?: string };
type Change =
  | (GithubChange & { key: "github" })
  | { op: "githubReviewed"; key: string }
  | { op: "phase"; key: string; title: string; position?: number }
  | { op: "template"; key: string; steps: StepSpec[] }
  | {
      op: "importIssue";
      key: string;
      phase: string;
      title: string;
      rationale: string;
      source?: IssueSource;
      planRef?: string;
      steps?: StepInput[];
      template?: string;
    }
  | { op: "refresh"; key: string; source: IssueSource; title: string }
  | { op: "edit"; key: string; rationale: string; title?: string }
  | { op: "move"; key: string; phase: string; position: number }
  | { op: "moveStep"; key: string; stepKey: string; position: number }
  | { op: "append"; key: string; step: StepInput }
  | { op: "review"; key: string; step: StepSpec; reviewed: true }
  | { op: "evidence" | "resolve"; key: string; stepKey: string; url: string };

export class BacklogError extends Error {
  constructor(
    readonly code: "BAD_REQUEST" | "NOT_FOUND" | "FORBIDDEN" | "CONFLICT",
    message: string,
  ) {
    super(message);
  }
}
function invalid(message: string): never {
  throw new BacklogError("BAD_REQUEST", message);
}
function conflict(message: string): never {
  throw new BacklogError("CONFLICT", message);
}
function missing(): never {
  throw new BacklogError("NOT_FOUND", "Backlog resource not found.");
}
function find<T extends { key: string }>(items: T[], key: string): T {
  return items.find((item) => item.key === key) ?? missing();
}

function validateGraph(steps: Map<string, StepSpec>) {
  const visited = new Set<string>();
  const path = new Set<string>();
  function visit(key: string) {
    if (visited.has(key)) return;
    if (path.has(key)) invalid("Cyclic step prerequisites.");
    const step = steps.get(key) ?? invalid("Unknown prerequisite.");
    path.add(key);
    for (const dependency of step.requires ?? []) visit(dependency);
    path.delete(key);
    visited.add(key);
  }
  for (const key of steps.keys()) visit(key);
}

const FIRST_EVIDENCE_BYTES = 1030;
const GATE_RESOLUTION_BYTES = 1200;

function validate(queue: Backlog) {
  const entries = entriesOf(queue);
  const steps = entries.flatMap((entry) => entry.steps);
  const reservedBytes = steps.reduce(
    (sum, step) =>
      sum +
      (step.evidence.length ? 0 : FIRST_EVIDENCE_BYTES) +
      (step.gate && !step.resolution ? GATE_RESOLUTION_BYTES : 0),
    0,
  );
  if (
    queue.templates.length > 16 ||
    queue.phases.length > 32 ||
    steps.length > 120 ||
    entries.some((entry) => entry.steps.length > 16) ||
    encodedJsonBytes(queue) + reservedBytes > 384 * 1024
  )
    conflict("Backlog size limit reached.");
  const index = stepIndex(queue);
  if (
    index.size !== steps.length ||
    new Set(steps.map((step) => step.taskId)).size !== steps.length
  )
    conflict("Duplicate step key or Task mapping.");
  const sources = entries.flatMap((entry) => (entry.source ? [entry.source.url] : []));
  if (new Set(sources).size !== sources.length) conflict("GitHub issue already linked.");
  validateGraph(index);
}

function sourceOf(source: IssueSource) {
  const repository = source.repository.toLowerCase();
  return { ...source, repository, url: `https://github.com/${repository}/issues/${source.number}` };
}

function qualify(entry: string, spec: StepSpec) {
  return {
    ...spec,
    requires: spec.requires?.map((ref) => (ref.includes("/") ? ref : `${entry}/${ref}`)),
  };
}

const defaultSteps: StepSpec[] = [
  {
    key: "plan",
    brief: "Plan the work described by this entry.",
    finish: "Link the proposed plan and its trade-offs.",
  },
  {
    key: "implement",
    brief: "Implement the approved plan.",
    finish: "Link the implementation and test results.",
    requires: ["plan"],
    gate: { kind: "decision", reason: "Approve the proposed plan" },
  },
];

async function mapStep(
  { tx, now }: CoordinationContext,
  writer: PlanWriter,
  plan: Plan,
  entry: string,
  { taskId, ...spec }: StepInput,
): Promise<BacklogStep> {
  if (isTerminalPlanStatus(plan.status)) conflict("This Plan is closed.");
  if (taskId) {
    const [existing] = await tx
      .select()
      .from(task)
      .where(
        and(eq(task.projectId, writer.projectId), eq(task.planId, plan.id), eq(task.id, taskId)),
      );
    if (!existing) missing();
    if (existing.claimedBySessionId || existing.status !== "todo")
      conflict("Only an unclaimed todo Task can be linked.");
  } else {
    const title = `${entry} / ${spec.key}`;
    taskId = randomUUID();
    await insertTask(
      tx,
      now,
      { ...writer, title, taskId },
      plan,
      creationFingerprint({ planId: plan.id, title, sessionId: writer.sessionId ?? null }),
    );
  }
  return { ...qualify(entry, spec), taskId, evidence: [], resolution: null };
}

function place<T>(items: T[], item: T, position: number) {
  if (position < 1 || position > items.length + 1) invalid("Position is outside the list.");
  items.splice(position - 1, 0, item);
}

async function applyChange(
  context: CoordinationContext,
  writer: PlanWriter,
  queue: Backlog,
  change: Change,
  revision: number,
) {
  const { tx, now } = context;
  const { projectId, principal } = writer;
  const { key } = change;
  const entries = entriesOf(queue);
  if (change.op === "githubConfigure") {
    if (principal.kind !== "user")
      throw new BacklogError("FORBIDDEN", "GitHub configuration requires a User.");
    const repository = change.repository.toLowerCase();
    const current = queue.github;
    if (
      current &&
      (current.repositoryId !== change.repositoryId || current.repository !== repository)
    )
      conflict("Project already bound to a different repository.");
    if (current && canonicalJson(current.fields) !== canonicalJson(change.fields))
      conflict("The repository field selection is fixed at import.");
    const policy = change.policy ??
      current?.policy ?? { phase: "github", labels: ["priority:high", "bug"], order: [] };
    if (!change.policy && !current && !queue.phases.some((phase) => phase.key === policy.phase))
      queue.phases.push({ key: policy.phase, title: "GitHub", entries: [] });
    find(queue.phases, policy.phase);
    if (policy.template) find(queue.templates, policy.template);
    queue.github = {
      repository,
      repositoryId: change.repositoryId,
      fields: change.fields,
      enabled: change.enabled,
      policy,
      lease: null,
      error: current?.error ?? null,
      changes: current?.changes ?? [],
      cursor: current?.cursor ?? null,
      lastSuccess: current?.lastSuccess ?? null,
    };
    return;
  }
  if (change.op === "githubStart" || change.op === "githubSync" || change.op === "githubFail") {
    const sync = queue.github;
    if (!sync?.enabled) conflict("GitHub refresh is disabled.");
    const status = refreshStatus(sync, now);
    const owner = creationFingerprint(principal);
    if (change.op === "githubStart") {
      if (status.running || (!change.force && !status.stale)) return;
      sync.error = status.error;
      sync.lease = {
        id: change.scanId,
        owner,
        expiresAt: new Date(now.getTime() + 90_000).toISOString(),
      };
      return;
    }
    if (!status.running || sync.lease?.id !== change.scanId || sync.lease.owner !== owner)
      conflict("GitHub scan lease lost.");
    sync.lease = null;
    if (change.op === "githubFail") {
      sync.error = change.error;
      return;
    }
    if (change.repository !== sync.repository || change.repositoryId !== sync.repositoryId)
      conflict("GitHub repository changed.");
    if (
      canonicalJson(sync.fields) !== canonicalJson(change.fields) ||
      change.issues.some(
        (issue) =>
          (!sync.fields.includes("labels") && issue.labels.length) ||
          (!sync.fields.includes("dependencies") &&
            (issue.blockedBy.length || issue.externalBlocker)) ||
          (!sync.fields.includes("pulls") && issue.pulls.length),
      )
    )
      conflict("Unexpected GitHub fields.");
    const scan = reconcileGithub(queue, sync, change.issues, now, conflict);
    for (const { issue, key } of scan.imports) {
      await applyChange(
        context,
        writer,
        queue,
        {
          op: "importIssue",
          key,
          title: issue.title,
          rationale: "Imported from GitHub",
          phase: sync.policy.phase,
          template: sync.policy.template,
          source: {
            repository: sync.repository,
            number: issue.number,
            state: issue.state,
            checkedAt: now.toISOString(),
          },
        },
        revision,
      );
    }
    scan.apply();
    if (change.cursor && (!sync.cursor || Date.parse(change.cursor) > Date.parse(sync.cursor)))
      sync.cursor = change.cursor;
    sync.lastSuccess = now.toISOString();
    sync.error = null;
    return;
  }
  if (change.op === "phase") {
    const current = queue.phases.findIndex((item) => item.key === key);
    const phase = current < 0 ? { key, title: change.title, entries: [] } : find(queue.phases, key);
    if (current >= 0) queue.phases.splice(current, 1);
    phase.title = change.title;
    place(
      queue.phases,
      phase,
      change.position ?? (current < 0 ? queue.phases.length + 1 : current + 1),
    );
    return;
  }
  if (change.op === "template") {
    const steps = new Map(change.steps.map((step) => [step.key, step]));
    if (steps.size !== change.steps.length) invalid("Duplicate template step.");
    validateGraph(steps);
    const existing = queue.templates.find((item) => item.key === key);
    if (existing) existing.steps = change.steps;
    else queue.templates.push({ key, steps: change.steps });
    return;
  }
  if (change.op === "importIssue") {
    if (entries.some((item) => item.key === key))
      conflict("Entry already exists. Use refresh for GitHub changes.");
    const phase = find(queue.phases, change.phase);
    const specs = change.template
      ? find(queue.templates, change.template).steps
      : (change.steps ?? defaultSteps);
    const title = change.title;
    const plan = change.planRef
      ? ((await resolvePlan(tx, projectId, change.planRef)) ?? missing())
      : await insertPlan(
          tx,
          now,
          { ...writer, id: randomUUID(), title },
          "",
          "active",
          creationFingerprint({
            title,
            body: "",
            status: "active",
            sessionId: writer.sessionId ?? null,
          }),
        );
    if (entries.some((item) => item.planId === plan.id)) conflict("Plan already linked.");
    const entry: BacklogEntry = {
      key,
      title,
      rationale: change.rationale,
      source: change.source ? sourceOf(change.source) : null,
      planId: plan.id,
      planKey: planKey(plan.number),
      steps: [],
    };
    for (const spec of specs) entry.steps.push(await mapStep(context, writer, plan, key, spec));
    phase.entries.push(entry);
    return;
  }
  const entry = find(entries, key);
  switch (change.op) {
    case "githubReviewed":
      if (principal.kind !== "user")
        throw new BacklogError("FORBIDDEN", "GitHub review requires a User.");
      if (!entry.github?.review) conflict("No pending GitHub review.");
      entry.github.review = null;
      if (queue.github) prioritize(queue, queue.github.policy);
      return;
    case "refresh": {
      if (entry.github) conflict("Use a GitHub rescan for a synchronized issue.");
      const source = sourceOf(change.source);
      if (entry.source) {
        if (entry.source.url !== source.url) conflict("Cannot replace the linked issue.");
        if (Date.parse(source.checkedAt) < Date.parse(entry.source.checkedAt))
          conflict("Older GitHub observation.");
      }
      entry.source = source;
      entry.title = change.title;
      return;
    }
    case "edit":
      if (change.title && entry.source) invalid("Refresh GitHub titles with their source.");
      entry.rationale = change.rationale;
      entry.title = change.title ?? entry.title;
      return;
    case "move": {
      const destination = find(queue.phases, change.phase);
      for (const phase of queue.phases)
        phase.entries = phase.entries.filter((item) => item !== entry);
      place(destination.entries, entry, change.position);
      if (entry.github) {
        entry.github.pinned = true;
        entry.github.priority = "pinned";
      }
      return;
    }
    case "moveStep": {
      const step = find(entry.steps, change.stepKey);
      entry.steps.splice(entry.steps.indexOf(step), 1);
      place(entry.steps, step, change.position);
      return;
    }
    case "append": {
      const plan = (await resolvePlan(tx, projectId, entry.planId)) ?? missing();
      entry.steps.push(await mapStep(context, writer, plan, key, change.step));
      return;
    }
    case "review": {
      if (principal.kind !== "user")
        throw new BacklogError("FORBIDDEN", "Scope review requires a User.");
      const step = find(entry.steps, change.step.key);
      if (step.gate && !change.step.gate) conflict("Resolve the existing gate explicitly.");
      const view = await loadTaskView(tx, step.taskId, now);
      if (view.claim || view.task.status !== "todo" || step.evidence.length || step.resolution)
        conflict("Preserve existing progress. Append a follow-up step.");
      entry.steps[entry.steps.indexOf(step)] = {
        ...qualify(key, change.step),
        taskId: step.taskId,
        evidence: [],
        resolution: null,
      };
      return;
    }
    case "evidence": {
      const step = find(entry.steps, change.stepKey);
      if (step.evidence.includes(change.url)) return;
      if (step.evidence.length >= 16) conflict("Step evidence limit reached.");
      step.evidence.push(change.url);
      return;
    }
    case "resolve": {
      const step = find(entry.steps, change.stepKey);
      if (principal.kind !== "user")
        throw new BacklogError("FORBIDDEN", "Gate resolution requires a User.");
      if (!step.gate || step.resolution) conflict("No pending gate.");
      const done = await completedRequirements(tx, projectId, stepIndex(queue), step);
      const waiting = prerequisite({ ...step, gate: undefined }, done);
      if (waiting) conflict(waiting);
      step.resolution = {
        userId: principal.userId,
        at: now.toISOString(),
        url: change.url,
        revision,
      };
      return;
    }
  }
}

export async function changeBacklog(
  db: Db,
  input: PlanWriter & { expectedRevision: number; change: Change },
) {
  const { projectId, principal, sessionId, change, expectedRevision } = input;
  const writer = { projectId, principal, sessionId };
  const fingerprint = sha256Hex(canonicalJson({ principal, sessionId: sessionId ?? null, change }));
  return withAuthorizedCoordinationLock(db, writer, async (context) => {
    const { tx, now } = context;
    const failure = await checkActorSession(tx, writer, now, { open: true });
    if (failure) return failure;
    const current = await revisionOf(tx, projectId);
    const revision = current?.revision ?? 0;
    if (expectedRevision !== revision) {
      if (
        expectedRevision < revision &&
        (await revisionOf(tx, projectId, expectedRevision + 1))?.fingerprint === fingerprint
      )
        return { status: "ok", revision, changed: false } as const;
      conflict(`Backlog is at revision ${revision}. Read 'hivemind backlog show' and retry.`);
    }
    const snapshot = current?.snapshot ?? { templates: [], phases: [] };
    const before = canonicalJson(snapshot);
    await applyChange(context, writer, snapshot, change, revision + 1);
    validate(snapshot);
    if (canonicalJson(snapshot) === before)
      return { status: "ok", revision, changed: false } as const;
    const stepKey =
      "stepKey" in change ? change.stepKey : "step" in change ? change.step.key : null;
    const payload = { revision: revision + 1, op: change.op, key: change.key, stepKey };
    const record = await insertEvent(tx, {
      projectId,
      type: "backlog.changed",
      actor: actorOf(writer),
      payload,
      now,
    });
    await tx
      .insert(backlogRevision)
      .values({ projectId, revision: revision + 1, eventId: record.id, snapshot, fingerprint });
    return { status: "ok", revision: revision + 1, changed: true } as const;
  });
}

export async function backlogHistory(db: Db, projectId: string, revision?: number) {
  const [row] = await db
    .select({ revision: backlogRevision.revision, snapshot: backlogRevision.snapshot, event })
    .from(backlogRevision)
    .innerJoin(event, and(eq(event.id, backlogRevision.eventId), eq(event.projectId, projectId)))
    .where(
      and(
        eq(backlogRevision.projectId, projectId),
        revision === undefined ? undefined : eq(backlogRevision.revision, revision),
      ),
    )
    .orderBy(desc(backlogRevision.revision))
    .limit(1);
  return row;
}
