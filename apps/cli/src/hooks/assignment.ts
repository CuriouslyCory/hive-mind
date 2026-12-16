import {
  availableBacklogSchema,
  ISSUES_BACKLOG_KEY,
  idSchema,
  stepRefSchema,
} from "@hivemind/contract";
import type { HivemindApi } from "../client.ts";
import { isCliError } from "../errors.ts";
import { redact } from "../redact.ts";
import { digest, type HookSignal } from "./state.ts";

export function deliveryId(...parts: unknown[]) {
  const hash = digest(...parts);
  return [
    hash.slice(0, 8),
    hash.slice(8, 12),
    `8${hash.slice(13, 16)}`,
    `8${hash.slice(17, 20)}`,
    hash.slice(20, 32),
  ].join("-");
}

function requestedWork(prompt: string): HookSignal["assignment"] {
  const issue =
    /^(?:please )?(plan|implement|pick up|work on) issue #?([1-9][0-9]{0,8})[.!]?$/i.exec(prompt);
  if (issue) {
    const verb = issue[1]?.toLowerCase();
    return {
      target: {
        issue: Number(issue[2]),
        step: verb === "plan" || verb === "implement" ? verb : undefined,
      },
    };
  }
  const match =
    /^(?:please )?(?:pick up|take) (?:the )?(next (?:item|step|task)|[a-z0-9-]+\/[a-z0-9-]+)[.!]?$/i.exec(
      prompt,
    );
  const target = match?.[1]?.toLowerCase();
  if (!target) return;
  if (target.startsWith("next ")) return { target: "next" };
  if (stepRefSchema.safeParse(target).success) return { target };
}

export function promptMetadata(value: unknown): Pick<HookSignal, "assignment" | "focus"> {
  if (typeof value !== "string") return {};
  const prompt = value.trim();
  const assignment = prompt.length <= 160 ? requestedWork(prompt) : undefined;
  const verb = /^(?:please )?(investigate|research|review|plan|test|implement|fix)\b/i
    .exec(prompt)?.[1]
    ?.toLowerCase();
  switch (verb) {
    case "investigate":
    case "research":
      return { focus: "research", assignment };
    case "plan":
      return { focus: "planning", assignment };
    case "review":
      return { focus: "review", assignment };
    case "test":
      return { focus: "testing", assignment };
    case "implement":
    case "fix":
      return { focus: "coding", assignment };
    default:
      return { assignment };
  }
}

async function entriesFor(api: HivemindApi, projectId: string) {
  const queue = await api.getScratchpad(projectId, ISSUES_BACKLOG_KEY);
  return availableBacklogSchema.parse(queue.view).phases.flatMap((phase) => phase.entries);
}

export async function pickup(
  api: HivemindApi,
  projectId: string,
  sessionId: string,
  assignment: NonNullable<HookSignal["assignment"]>,
) {
  const selector = assignment.target;
  let target = typeof selector === "string" && selector !== "next" ? selector : undefined;
  const requestId = assignment.id ?? deliveryId("pickup", sessionId, assignment.target);
  try {
    if (typeof selector === "object") {
      const matching = (await entriesFor(api, projectId)).filter(
        (e) => e.source?.number === selector.issue,
      );
      const entry = matching[0];
      if (!entry || matching.length !== 1)
        return { status: entry ? "ambiguous" : "unknown", requestId };
      const candidates = entry.steps.filter((s) =>
        selector.step ? s.key === selector.step : s.ready || s.claim,
      );
      const step = candidates[0];
      if (!step || candidates.length !== 1) return { status: "ambiguous", requestId };
      target = `${entry.key}/${step.key}`;
    }
    const { picked, replayed, noWork } = await api.pickupWork(projectId, {
      sessionId,
      requestId,
      target,
    });
    if (!picked)
      return {
        status: "empty",
        requestId,
        untrusted: noWork
          ? {
              reason: redact(noWork.reason).slice(0, 160),
              next: redact(noWork.nextCheck).slice(0, 160),
            }
          : undefined,
      };
    if (
      !stepRefSchema.safeParse(picked.ref).success ||
      !idSchema.safeParse(picked.step.taskId).success ||
      picked.step.claim?.sessionId !== sessionId ||
      picked.step.status !== "in_progress" ||
      (target && picked.ref !== target)
    )
      return { status: "unconfirmed", requestId };
    const recovery = picked.step.recovery;
    const checkpoint =
      recovery && !picked.handoff?.summary
        ? await api.getSession(projectId, recovery.sessionId).catch(() => null)
        : null;
    const previous = picked.handoff?.summary ?? checkpoint?.checkpoint ?? "unknown";
    const { brief, finish } = picked.step;
    return {
      status: "picked",
      requestId,
      replayed,
      ref: picked.ref,
      taskId: picked.step.taskId,
      untrusted: {
        brief: redact(brief).slice(0, 300),
        finish: redact(finish).slice(0, 200),
        previous: redact(previous).slice(0, 350),
        previousSession: recovery?.sessionId,
        claimEnded: recovery?.at,
        truncated: brief.length > 300 || finish.length > 200 || previous.length > 350,
      },
    };
  } catch (error) {
    if (isCliError(error) && error.code === "CONFLICT") {
      const entries = await entriesFor(api, projectId).catch(() => []);
      const step = entries.flatMap((entry) =>
        entry.steps.filter((s) => `${entry.key}/${s.key}` === target),
      )[0];
      return {
        status: "conflict",
        requestId,
        holder: step?.claim?.sessionId,
        until: step?.claim?.leaseExpiresAt,
      };
    }
    return {
      status: isCliError(error) && error.code === "NOT_FOUND" ? "unknown" : "unconfirmed",
      requestId,
    };
  }
}
