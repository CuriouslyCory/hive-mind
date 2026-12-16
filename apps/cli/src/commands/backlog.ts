import {
  backlogChangeSchema,
  ISSUES_BACKLOG_KEY,
  MAX_MANAGEMENT_BODY_BYTES,
} from "@hivemind/contract";
import { z } from "zod";
import type { CommandDefinition } from "../command.ts";
import { usageError } from "../errors.ts";
import { readTextFlags } from "../text-input.ts";
import {
  optionalSessionOf,
  PROJECT_OPTION,
  projectOf,
  SESSION_OPTION,
  stringOption,
} from "./coordination.ts";

const step = z.looseObject({
  key: z.string(),
  taskId: z.string(),
  status: z.string(),
  planStatus: z.string(),
  ready: z.boolean(),
  waiting: z.string().nullable(),
  claim: z.looseObject({ sessionId: z.string(), leaseExpiresAt: z.string() }).nullable(),
  recovery: z.looseObject({ sessionId: z.string(), at: z.string() }).nullable(),
  brief: z.string(),
  finish: z.string(),
  scopes: z.array(z.string()).optional(),
  requires: z.array(z.string()).optional(),
  evidence: z.array(z.string()),
  resolution: z
    .looseObject({ userId: z.string(), url: z.string(), revision: z.number() })
    .nullable(),
  blockedReason: z.string().nullable(),
});
const entry = z.looseObject({
  key: z.string(),
  title: z.string(),
  planKey: z.string(),
  rationale: z.string(),
  source: z.looseObject({ url: z.string(), state: z.string(), checkedAt: z.string() }).nullable(),
  steps: z.array(step),
});
const queue = z.looseObject({
  revision: z.number(),
  phases: z.array(z.looseObject({ key: z.string(), title: z.string(), entries: z.array(entry) })),
});

export function backlogLines(view: unknown, compact = false) {
  const parsed = queue.safeParse(view);
  if (!parsed.success) return ["Backlog view unavailable on this server or CLI. See --json."];
  const lines = [`Issues & backlog (revision ${parsed.data.revision})`];
  for (const phase of parsed.data.phases) {
    lines.push(`${phase.key}  ${phase.title}`);
    for (const item of phase.entries) {
      const source = item.source;
      lines.push(
        `  ${item.key}  ${item.planKey}  ${item.title}`,
        `    ${source ? `${source.url}  ${source.state}  checked ${source.checkedAt}` : "local"}  ${item.rationale}`,
      );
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
    return { data: view, human: backlogLines(view) };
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
    "Use phase, template, importIssue, edit, refresh, move, moveStep, append, review, evidence or resolve. See docs/cli.md for fields. Review and gate resolution require a User login.",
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
