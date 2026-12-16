import {
  availableBacklogSchema,
  avoidedWorkSchema,
  checkpointSchema,
  decisionTextSchema,
  evidenceUrlSchema,
  ISSUES_BACKLOG_KEY,
  stepRefSchema,
  textSchema,
} from "@hivemind/contract";
import { z } from "zod";
import type { CommandDefinition } from "../command.ts";
import { CliError, usageError } from "../errors.ts";
import { deliveryId } from "../hooks/assignment.ts";
import { publish } from "../hooks/routing.ts";
import { findProjectConfig } from "../project-resolution.ts";
import { redact } from "../redact.ts";
import {
  choiceOf,
  PROJECT_OPTION,
  projectOf,
  SESSION_OPTION,
  sessionOf,
  stringOption,
} from "./coordination.ts";

const words = textSchema(280);
const fields = z.strictObject({
  step: stepRefSchema.optional(),
  outcome: words.optional(),
  evidence: evidenceUrlSchema.optional(),
  remaining: words.optional(),
  next: words.optional(),
  decision: decisionTextSchema.optional(),
  blocker: words.optional(),
  owner: textSchema(100).optional(),
});
const descriptions = {
  step: "Held entry/step to link evidence or block",
  outcome: "What happened",
  evidence: "Result URL",
  remaining: "Remaining work",
  next: "Next check or action",
  decision: "Decision to record on the linked Plan",
  blocker: "What prevents progress",
  owner: "Who can clear the blocker",
};
export const checkpoint: CommandDefinition = {
  name: "checkpoint",
  summary: "Save a partial Session handoff without completing a Task",
  description:
    "Replaces the previous checkpoint. Include all known facts. With --step, evidence is linked to the held step and a blocker blocks its Task. A decision records a Plan decision and never resolves a gate.",
  examples: [
    'hivemind checkpoint --step ship/plan --outcome "Drafted" --evidence https://example.org/plan --remaining "Approval" --next "Ask release lead"',
  ],
  options: {
    project: PROJECT_OPTION,
    avoided: {
      type: "string",
      description: "Work hive-mind helped avoid (conflict, duplicate-work, exploration)",
    },
    session: SESSION_OPTION,
    ...Object.fromEntries(
      Object.entries(descriptions).map(([key, description]) => [
        key,
        { type: "string" as const, description },
      ]),
    ),
  },
  async run(context) {
    const sessionId = sessionOf(context).toLowerCase();
    const id = await projectOf(context);
    const value = stringOption(context, "avoided");
    const avoided =
      value === undefined ? undefined : choiceOf(value, avoidedWorkSchema.options, "--avoided");
    const parsed = fields.safeParse(
      Object.fromEntries(Object.keys(descriptions).map((key) => [key, stringOption(context, key)])),
    );
    if (!parsed.success)
      throw usageError(
        "Invalid checkpoint field. Use one-line text, an entry/step key and an HTTP(S) evidence URL.",
      );
    const { step, outcome, evidence, remaining, next, decision, blocker, owner } = parsed.data;
    if (!outcome && !evidence && !remaining && !next && !decision && !blocker)
      throw usageError("Provide at least one checkpoint fact.");
    if (!!blocker !== !!owner) throw usageError("Use --blocker and --owner together.");
    const text = [
      ...(step ? [`Step: ${step}`] : []),
      `Outcome: ${outcome ?? "unknown"}`,
      `Evidence: ${evidence ?? "unknown"}`,
      ...(decision ? [`Decision: ${decision}`] : []),
      ...(blocker ? [`Blocker: ${blocker} (owner: ${owner})`] : []),
      `Remaining: ${remaining ?? "unknown"}`,
      `Next: ${next ?? "unknown"}`,
    ].join("\n");
    const api = await context.api();
    if (!checkpointSchema.safeParse(text).success || redact(text) !== text)
      throw usageError("Checkpoint must fit 1536 bytes and contain no credentials.");
    const session = await api.getSession(id, sessionId);
    let planRef = session.attachedPlanKey;
    let taskId: string | undefined;
    if (step) {
      const queue = availableBacklogSchema.parse(
        (await api.getScratchpad(id, ISSUES_BACKLOG_KEY)).view,
      );
      const [key, stepKey] = step.split("/");
      const entry = queue.phases.flatMap((p) => p.entries).find((e) => e.key === key);
      const item = entry?.steps.find((s) => s.key === stepKey);
      if (!entry || !item || item.claim?.sessionId !== sessionId)
        throw new CliError("CONFLICT", "This Session must hold the specified step.");
      taskId = item.taskId;
      planRef = entry.planKey;
      if (evidence && !item.evidence.includes(evidence)) {
        await api.changeBacklog(id, {
          expectedRevision: queue.revision,
          sessionId,
          change: { op: "evidence", key: entry.key, stepKey: item.key, url: evidence },
        });
      }
    }
    if (decision) {
      if (!planRef) throw usageError("A decision needs a linked Plan or --step.");
      await api.recordPlanDecision(id, {
        sessionId,
        planRef,
        text: decision,
        eventId: deliveryId("decision", sessionId, planRef, decision),
      });
    }
    if (blocker && taskId)
      await api.blockTask(id, { sessionId, taskId, reason: `${blocker} (owner: ${owner})` });
    const result = await api.updateSession(id, { sessionId, checkpoint: text });
    const binding = await findProjectConfig({ cwd: context.cwd });
    const delivered =
      binding?.config.projectId === id
        ? await publish(api, binding.dir, id, sessionId, {
            kind: "checkpoint",
            text,
            taskId,
            url: evidence,
          })
        : [];
    return {
      usage: {
        projectId: id,
        sessionId,
        source: "checkpoint",
        reportText: Object.values(parsed.data).filter(Boolean).join("\n"),
        avoided,
      },
      data: { ...result, delivered },
      human: [`Saved checkpoint for Session ${sessionId}.`, text],
    };
  },
};
