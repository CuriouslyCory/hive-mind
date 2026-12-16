import {
  backlogChangeSchema,
  ISSUES_BACKLOG_KEY,
  MAX_MANAGEMENT_BODY_BYTES,
  stepRefSchema,
} from "@hivemind/contract";
import { backlogQueue, type WorkBrief } from "../client.ts";
import type { CommandDefinition } from "../command.ts";
import { usageError } from "../errors.ts";
import { readTextFlags } from "../text-input.ts";
import {
  createWithRecovery,
  creationId,
  idOption,
  optionalSessionOf,
  PROJECT_OPTION,
  projectOf,
  SESSION_OPTION,
  sessionOf,
  stringOption,
  usageSessionOf,
} from "./coordination.ts";

export function backlogLines(view: unknown, compact = false) {
  const parsed = backlogQueue.safeParse(view);
  if (!parsed.success) return ["Backlog view unavailable on this server or CLI. See --json."];
  const lines = [`Issues & backlog (revision ${parsed.data.revision})`];
  const { github, refresh } = parsed.data;
  if (github && refresh) {
    lines.push(
      `GitHub ${github.repository}  ${github.enabled ? "enabled" : "disabled"}  ${refresh.stale ? "stale" : "fresh"}${refresh.running ? " refreshing" : ""}${refresh.partial ? " partial" : ""}  last success ${github.lastSuccess ?? "never"}  cursor ${github.cursor ?? "none"}`,
    );
    if (refresh.error) lines.push(`  Error ${refresh.error}`);
    for (const change of github.changes)
      lines.push(
        `  ${change.key}  ${change.reason}${refresh.actionable.includes(change.key) ? "  actionable" : ""}`,
      );
  }
  for (const phase of parsed.data.phases) {
    lines.push(`${phase.key}  ${phase.title}`);
    for (const item of phase.entries) {
      const source = item.source;
      lines.push(
        `  ${item.key}  ${item.planKey}  ${item.title}`,
        `    ${source ? `${source.url}  ${source.state}  checked ${source.checkedAt}` : "local"}  ${item.rationale}`,
      );
      const info = item.github;
      if (info) {
        lines.push(`    Priority ${info.priority}${info.review ? `  review ${info.review}` : ""}`);
        for (const pr of info.pulls) lines.push(`    PR #${pr.number}  ${pr.state}`);
      }
      for (const step of item.steps) {
        lines.push(
          `    ${item.key}/${step.key}  ${step.taskId}  Plan ${step.planStatus}  Task ${step.status}  ${step.ready ? "ready" : (step.waiting ?? "")}`,
        );
        if (step.claim)
          lines.push(`      Held by ${step.claim.sessionId} until ${step.claim.leaseExpiresAt}`);
        if (step.recovery)
          lines.push(
            `      Previous Session ${step.recovery.sessionId} (claim ended ${step.recovery.at})`,
          );
        if (step.blockedReason) lines.push(`      ${step.blockedReason}`);
        if (compact) continue;
        lines.push(`      ${step.brief}`, `      Finish: ${step.finish}`);
        if (step.scopes?.length) lines.push(`      Scopes: ${step.scopes.join(", ")}`);
        if (step.requires?.length) lines.push(`      Requires: ${step.requires.join(", ")}`);
        if (step.resolution)
          lines.push(
            `      Resolved by ${step.resolution.userId} at revision ${step.resolution.revision}  ${step.resolution.url}`,
          );
        for (const url of step.evidence) lines.push(`      Evidence: ${url}`);
      }
    }
  }
  return lines;
}

export const backlogShow: CommandDefinition = {
  name: "backlog show",
  examples: ["hivemind backlog show --json"],
  summary: "Read the prioritized issue backlog with live Task progress and claims",
  options: { project: PROJECT_OPTION },
  async run(context) {
    const id = await projectOf(context);
    const { view } = await (await context.api()).getScratchpad(id, ISSUES_BACKLOG_KEY);
    return {
      usage: { projectId: id, sessionId: usageSessionOf(context), source: "backlog show" },
      data: view,
      human: backlogLines(view),
    };
  },
};

function revisionOf(value: string | undefined) {
  if (!value || !/^(0|[1-9][0-9]{0,9})$/.test(value) || Number(value) > 2147483647)
    throw usageError("Pass the whole revision number from 'hivemind backlog show'.");
  return Number(value);
}

export const backlogApply: CommandDefinition = {
  name: "backlog apply",
  summary: "Apply one JSON change to the backlog at an expected revision",
  description:
    "Use phase, template, importIssue, edit, refresh, move, moveStep, append, review, evidence, resolve, githubConfigure or githubReviewed. See docs/cli.md for fields. Review and gate resolution require a User login.",
  options: {
    project: PROJECT_OPTION,
    session: SESSION_OPTION,
    "expected-revision": {
      type: "string",
      valueName: "n",
      description: "Required backlog revision from 'backlog show'",
    },
    change: { type: "string", valueName: "json", description: "One backlog change" },
    "change-file": {
      type: "string",
      valueName: "path",
      description: "Read the JSON change from a file or - for stdin",
    },
  },
  examples: [
    `hivemind backlog apply --expected-revision 0 --change '{"op":"phase","key":"now","title":"Now"}'`,
  ],
  async run(context) {
    const expectedRevision = revisionOf(stringOption(context, "expected-revision"));
    const raw = await readTextFlags(
      context,
      { text: "change", file: "change-file" },
      MAX_MANAGEMENT_BODY_BYTES,
    );
    if (!raw) throw usageError("Supply --change or --change-file.");
    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch {
      throw usageError("Expected a JSON backlog change.");
    }
    const parsed = backlogChangeSchema.safeParse(value);
    if (!parsed.success)
      throw usageError(
        parsed.error.issues
          .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
          .join("\n")
          .slice(0, 1024),
      );
    const input = { expectedRevision, change: parsed.data, sessionId: optionalSessionOf(context) };
    if (Buffer.byteLength(JSON.stringify(input)) > MAX_MANAGEMENT_BODY_BYTES)
      throw usageError("Backlog request exceeds 16 KiB.");
    const id = await projectOf(context);
    const result = await (await context.api()).changeBacklog(id, input);
    return {
      data: result,
      human: [
        `Backlog ${result.changed ? "updated" : "unchanged"} at revision ${result.revision}.`,
      ],
    };
  },
};
export const backlogHistory: CommandDefinition = {
  name: "backlog history",
  examples: ["hivemind backlog history --revision 1"],
  summary: "Show one saved backlog revision and the Event that wrote it",
  options: {
    project: PROJECT_OPTION,
    revision: { type: "string", valueName: "n", description: "Revision to show (default latest)" },
  },
  async run(context) {
    const value = stringOption(context, "revision");
    const id = await projectOf(context);
    const result = await (await context.api()).backlogHistory(
      id,
      value === undefined ? undefined : revisionOf(value),
    );
    return {
      data: result,
      human: [
        `Revision ${result.revision}  ${result.op} ${result.key}  ${result.createdAt}  ${JSON.stringify(result.actor)}  Event ${result.eventId}`,
        JSON.stringify(result.snapshot, null, 2),
      ],
    };
  },
};

function workLines({
  ref,
  priority,
  phase,
  entry,
  step,
  scope,
  external,
  handoff,
  prerequisites,
}: WorkBrief) {
  const lines = [
    `${ref}  ${phase} #${priority}  ${entry.planKey}  ${entry.title}`,
    `  Task ${step.taskId}  ${entry.rationale}`,
    `  ${step.brief}`,
    `  Finish: ${step.finish}`,
  ];
  if (step.claim)
    lines.push(`  Claimed by ${step.claim.sessionId} until ${step.claim.leaseExpiresAt}`);
  if (entry.source)
    lines.push(
      `  ${entry.source.url}  ${entry.source.state}  ${external} (checked ${entry.source.checkedAt})`,
    );
  if (step.scopes?.length) lines.push(`  Expected Scopes: ${step.scopes.join(", ")}`);
  const match = scope.overlap;
  if (match)
    lines.push(
      `  Overlap with ${match.against}: ${match.pattern} matches ${match.source} ${JSON.stringify(match.value)} at ${JSON.stringify(match.witness)}`,
    );
  else if (!scope.gaps.length) lines.push("  No Scope overlap found.");
  for (const gap of scope.gaps) lines.push(`  Scope check incomplete: ${gap}`);
  for (const prerequisite of prerequisites)
    lines.push(`  Requires ${prerequisite.ref}  ${prerequisite.evidence.join(" ")}`);
  if (step.gate) lines.push(`  ${step.gate.kind}: ${step.gate.reason}  ${step.resolution?.url}`);
  if (step.recovery)
    lines.push(
      `  Previous Session ${step.recovery.sessionId} (claim ended ${step.recovery.at})`,
      `  ${handoff?.intent}  ${handoff?.summary ?? "No final summary."}`,
    );
  for (const url of step.evidence) lines.push(`  Evidence: ${url}`);
  return lines;
}

export const backlogRecommend: CommandDefinition = {
  name: "backlog recommend",
  summary: "Rank ready steps alongside live work without claiming anything",
  examples: ["hivemind backlog recommend --limit 2 --json"],
  options: {
    project: PROJECT_OPTION,
    limit: { type: "string", valueName: "n", description: "Number of picks, 1 to 3 (default 3)" },
  },
  async run(context) {
    const limit = stringOption(context, "limit") ?? "3";
    if (!/^[123]$/.test(limit)) throw usageError("--limit must be 1, 2 or 3.");
    const id = await projectOf(context);
    const data = await (await context.api()).recommendWork(id, Number(limit));
    const human = [`Recommendations at revision ${data.revision} (unclaimed)`];
    if (data.noWork) human.push(data.noWork.reason, data.noWork.nextCheck);
    for (const [index, item] of data.recommendations.entries()) {
      const [title, ...details] = workLines(item);
      human.push(`${index + 1}. ${title}`, ...details);
    }
    for (const item of data.skipped)
      human.push(`Skipped ${item.ref}  ${item.reason}  ${item.nextCheck}`);
    return {
      usage: {
        projectId: id,
        sessionId: usageSessionOf(context),
        source: "backlog recommend",
        overlaps: data.recommendations.filter((item) => item.scope.overlap).length,
        handoffs: data.recommendations.filter((item) => item.handoff).length,
      },
      data,
      human,
    };
  },
};

export const backlogPickup: CommandDefinition = {
  name: "backlog pickup",
  summary: "Claim, focus and start one exact step or the best available step",
  args: [{ name: "entry/step", description: "Exact step to pick up (default best available)" }],
  options: { project: PROJECT_OPTION, session: SESSION_OPTION, id: idOption("pickup") },
  examples: ["hivemind backlog pickup docs/verify", "hivemind backlog pickup --json"],
  async run(context) {
    const target = context.args[0];
    if (target !== undefined && !stepRefSchema.safeParse(target).success)
      throw usageError("Expected an exact entry/step key.");
    const sessionId = sessionOf(context);
    const requestId = creationId(context);
    const id = await projectOf(context);
    const api = await context.api();
    const data = await createWithRecovery(
      context,
      { what: "pickup", id: requestId, inspect: `hivemind backlog show --project ${id}` },
      () => api.pickupWork(id, { sessionId, requestId, target }),
    );
    const human = [`${data.replayed ? "Replayed pickup" : "Pickup"} ${requestId}`];
    if (data.picked) human.push(...workLines(data.picked));
    if (data.noWork) human.push(data.noWork.reason, data.noWork.nextCheck);
    return {
      usage: {
        projectId: id,
        sessionId,
        source: "backlog pickup",
        handoffs: data.picked?.handoff ? 1 : 0,
        overlaps: data.picked?.scope.overlap ? 1 : 0,
      },
      data,
      human,
    };
  },
};
