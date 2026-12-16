import { randomUUID } from "node:crypto";
import { SESSION_ABANDONED_AFTER_SECONDS } from "@hivemind/contract";
import type { HivemindApi } from "../client.ts";
import type { CommandContext, CommandDefinition } from "../command.ts";
import { isCliError } from "../errors.ts";
import { pickup } from "../hooks/assignment.ts";
import { briefing } from "../hooks/briefing.ts";
import { harnesses, harnessNames, harnessProject } from "../hooks/harness.ts";
import { inspectProcessBirth, launchWorker, processBirth } from "../hooks/process.ts";
import { publish } from "../hooks/routing.ts";
import { interval, synchronize } from "../hooks/session.ts";
import {
  digest,
  type HookSignal,
  type Run,
  type RunStore,
  runStore,
  signalSchema,
} from "../hooks/state.ts";
import { stringifyForTerminal } from "../output.ts";
import { bindingDirFor, findProjectConfig } from "../project-resolution.ts";
import type { UsageSample } from "../usage.ts";
import { backgroundRefresh } from "./github.ts";

class RecordingFailure extends Error {}

export function recordingFailure(error: unknown) {
  if (error instanceof RecordingFailure) return error.message;
  if (isCliError(error)) {
    if (error.exitCode === 3 || error.exitCode === 4) return "access-denied";
    if (error.code === "NETWORK_ERROR" || error.code === "TIMEOUT") return "offline";
    if (error.code === "CANCELLED") return "timeout";
  }
  return "recording-failed";
}

function bounded(context: CommandContext) {
  return { ...context, signal: AbortSignal.any([context.signal, AbortSignal.timeout(5000)]) };
}

async function principalOf(api: HivemindApi, projectId: string) {
  const principal = await api.me();
  if (principal.kind === "projectKey" && principal.projectId !== projectId)
    throw new RecordingFailure("wrong-project");
  return digest(principal.kind, principal.kind === "user" ? principal.user.id : principal.keyId);
}

async function newRun(input: HookSignal, target: string): Promise<Run> {
  const birth = await processBirth(input.pid);
  if (!birth) throw new RecordingFailure("harness-exited");
  const thread = input.threadId ? digest(input.harness, input.threadId).slice(0, 16) : null;
  return {
    target,
    principal: null,
    sessionId: randomUUID(),
    confirmed: false,
    agent: [input.harness, input.childId ? "child" : null, thread ? `thread ${thread}` : null]
      .filter(Boolean)
      .join(" "),
    intent: input.focus ? `Project work (${input.focus})` : "Working in this Project",
    pid: input.pid,
    birth,
    worker: null,
    sequence: -1,
    activities: 0,
    status: "active",
    nextAt: 0,
    phase: input.event === "end" ? "ignored" : "starting",
    summary: null,
    degraded: null,
  };
}

function terminal(run: Run) {
  return run.phase === "ignored" || run.phase === "ended" || run.phase === "abandoned";
}

function applySignal(run: Run, input: HookSignal, dedupeKey?: string) {
  if (input.sequence <= run.sequence || terminal(run) || run.phase === "ending") return;
  run.sequence = input.sequence;
  run.lastEventKey = dedupeKey;
  if (input.event === "end") {
    run.phase = run.principal ? "ending" : "ignored";
    return;
  }
  if (input.focus) {
    run.intent = `Project work (${input.focus})`;
    run.pendingFocus = true;
    run.nextAt = 0;
  }
  if (input.event === "activity") run.activities++;
  const wasIdle = run.status === "idle";
  run.status = input.event === "idle" || input.event === "stop" ? "idle" : "active";
  if (run.status === "idle") {
    run.idleSince = wasIdle ? (run.idleSince ?? Date.now()) : Date.now();
    run.briefed = false;
  } else {
    run.idleSince = undefined;
  }
  if (input.event !== "activity" || run.activities === 1) run.nextAt = 0;
}

type AdapterSignal = Omit<HookSignal, "sequence"> & {
  sequence?: number;
  dedupeKey?: string;
  singleBriefingPerTurn?: boolean;
};

const abandonedMs = SESSION_ABANDONED_AFTER_SECONDS * 1000;

function startsWork(event: HookSignal["event"]) {
  return event === "start" || event === "resume" || event === "activity";
}

function resetAbandonedRun(run: Run, input: HookSignal, dedupeKey?: string) {
  run.sessionId = randomUUID();
  run.pendingFocus = undefined;
  run.intent = "Working in this Project";
  run.confirmed = false;
  run.briefed = false;
  run.lastEventKey = undefined;
  run.idleSince = undefined;
  run.worker = null;
  run.sequence = -1;
  run.activities = 0;
  run.status = "active";
  run.nextAt = 0;
  run.phase = "starting";
  run.summary = null;
  run.degraded = null;
  applySignal(run, input, dedupeKey);
}

async function record(
  context: CommandContext,
  store: RunStore,
  key: string,
  signal?: AdapterSignal,
  finalize = false,
) {
  const binding = await findProjectConfig({ cwd: context.cwd });
  if (!binding) throw new RecordingFailure("missing-binding");
  const projectId = binding.config.projectId;
  const target = digest(context.origin().origin, projectId, binding.dir);
  let run = await store.read();
  const input = signal && { ...signal, sequence: signal.sequence ?? (run?.sequence ?? -1) + 1 };
  if (run && run.target !== target) throw new RecordingFailure("binding-changed");
  if (!input && (!run || run.worker !== process.pid)) throw new RecordingFailure("helper-replaced");
  if (run && input && run.pid !== input.pid) throw new RecordingFailure("different-process");
  let fresh = !run;
  if (
    run &&
    input &&
    run.adapter === "antigravity" &&
    run.phase === "abandoned" &&
    startsWork(input.event)
  ) {
    resetAbandonedRun(run, input, signal?.dedupeKey);
    fresh = true;
  }
  if (
    signal?.dedupeKey &&
    run &&
    !fresh &&
    !input?.assignment &&
    !input?.update &&
    run.lastEventKey === signal.dedupeKey &&
    run.confirmed &&
    run.phase === "live" &&
    (run.degraded === null || run.degraded === "scopes-incomplete")
  ) {
    return result(projectId, run);
  }
  if (!run) {
    if (!input) throw new RecordingFailure("missing-run");
    run = await newRun(input, target);
    const adapter = harnessNames.find((name) => name === input.harness);
    if (signal?.sequence === undefined && adapter) run.adapter = adapter;
    await store.insert(run);
  }
  let api: HivemindApi;
  try {
    api = await context.api({ signal: context.signal, timeoutMs: 3000 });
    const principal = await principalOf(api, projectId);
    if (run.principal && run.principal !== principal)
      throw new RecordingFailure("principal-changed");
    if (input && input.event === "end" && !run.principal) run.phase = "ignored";
    run.principal = principal;
  } catch (error) {
    const failure = recordingFailure(error);
    if (!terminal(run) && (failure === "offline" || failure === "timeout" || !input)) {
      if (input) applySignal(run, input, signal?.dedupeKey);
      run.degraded = failure;
      run.nextAt = Date.now() + interval;
      await store.save(run);
    }
    throw error;
  }
  if (terminal(run)) {
    await store.save(run);
    return result(projectId, run);
  }
  if (finalize) {
    if (run.phase !== "ending") {
      run.phase = run.principal ? "ending" : "ignored";
      await store.save(run);
    }
  } else if (input) {
    applySignal(run, input, signal?.dedupeKey);
    await store.save(run);
  }
  try {
    await synchronize({ ...context, cwd: binding.dir }, store, run, api, projectId, fresh);
    if (
      run.adapter === "antigravity" &&
      input &&
      startsWork(input.event) &&
      run.phase === "abandoned"
    ) {
      resetAbandonedRun(run, input, signal?.dedupeKey);
      await store.save(run);
      await synchronize({ ...context, cwd: binding.dir }, store, run, api, projectId, true);
    }
  } catch (error) {
    run.degraded = recordingFailure(error);
    run.nextAt = Date.now() + interval;
  }
  if (
    input &&
    !terminal(run) &&
    run.phase !== "ending" &&
    run.degraded !== "access-denied" &&
    (!run.worker || !(await processBirth(run.worker))) &&
    (await processBirth(run.pid)) === run.birth
  ) {
    try {
      run.worker = await launchWorker(context, key, binding.dir);
    } catch {
      run.degraded = "helper-unavailable";
    }
  }
  await store.save(run);
  if (input?.update && input.sequence === run.sequence && run.phase === "live") {
    try {
      await publish(api, binding.dir, projectId, run.sessionId, input.update);
    } catch {
      run.degraded = "delivery-failed";
      await store.save(run);
    }
  }
  const assignment = input?.assignment;
  const wantsBriefing =
    run.phase === "live" &&
    (input?.event === "start" || input?.event === "resume") &&
    (!signal?.singleBriefingPerTurn || !run.briefed || !!assignment);
  if (wantsBriefing) {
    const work =
      assignment && input.sequence === run.sequence && run.status === "active"
        ? await pickup(api, projectId, run.sessionId, assignment)
        : undefined;
    if (work?.status === "unconfirmed") run.degraded ??= "pickup-unconfirmed";
    try {
      const overview = await briefing(api, projectId, run.sessionId);
      if (signal?.singleBriefingPerTurn) {
        run.briefed = true;
        await store.save(run);
      }
      return result(projectId, run, overview, work);
    } catch {
      run.degraded ??= "briefing-unavailable";
      await store.save(run);
      return result(projectId, run, undefined, work);
    }
  }
  return result(projectId, run);
}

function result(
  projectId: string,
  run: Run,
  overview?: Awaited<ReturnType<typeof briefing>>,
  work?: Awaited<ReturnType<typeof pickup>>,
) {
  const sessionId = run.confirmed ? run.sessionId : null;
  const status = run.phase === "live" ? run.status : run.phase;
  return {
    projectId,
    sessionId,
    status,
    degraded: run.degraded,
    briefing: overview ?? null,
    pickup: work ?? null,
  };
}

export function briefingUsage(
  recorded: ReturnType<typeof result>,
  source: UsageSample["source"],
  contextText: string,
): UsageSample | undefined {
  const { projectId, sessionId, briefing } = recorded;
  if (!sessionId || !contextText) return undefined;
  return {
    projectId,
    sessionId,
    source: recorded.pickup?.status === "conflict" ? "hook pickup conflict" : source,
    contextText,
    overlaps: briefing?.overlaps.length ?? 0,
    heldSteps:
      briefing?.steps.filter((step) => step.holder && step.holder !== sessionId).length ?? 0,
    handoffs: briefing?.handoffs.length ?? 0,
  };
}

function isTransientFinalizationFailure(failure: string | null) {
  return failure === "offline" || failure === "timeout" || failure === "recording-failed";
}

async function finalizeOnExit(context: CommandContext, store: RunStore, key: string) {
  const retryDelays = [1000, 2000, 4000];
  for (let attempt = 0; attempt <= retryDelays.length; attempt++) {
    if (context.signal.aborted) return;
    const project = await harnessProject(context, harnesses.antigravity);
    if (!project || (await project.disabled())) return;
    let shouldRetry = false;
    await store.locked(async () => {
      const latest = await store.read();
      if (
        !latest ||
        latest.worker !== process.pid ||
        terminal(latest) ||
        latest.adapter !== "antigravity" ||
        (latest.status !== "idle" && latest.phase !== "ending")
      )
        return;
      try {
        const data = await record(bounded(context), store, key, undefined, true);
        await project
          .report("ProcessExit", data.degraded, !!data.sessionId && !data.degraded)
          .catch(() => {});
        const done =
          data.status === "ended" || data.status === "abandoned" || data.status === "ignored";
        shouldRetry = !done && isTransientFinalizationFailure(data.degraded);
      } catch (error) {
        const degraded = recordingFailure(error);
        await project.report("ProcessExit", degraded, false).catch(() => {});
        shouldRetry = isTransientFinalizationFailure(degraded);
      }
    });
    if (!shouldRetry || attempt === retryDelays.length) return;
    await context.clock.sleep(retryDelays[attempt] as number, context.signal);
  }
}

async function watch(context: CommandContext, key: string) {
  const store = await runStore(context.env, key);
  const stopped = new AbortController();
  let checked = false;
  let retriedIdleSequence = -1;
  try {
    while (!context.signal.aborted) {
      await context.clock.sleep(1000, context.signal);
      const run = await store.read();
      if (!run || run.worker !== process.pid || terminal(run) || run.phase === "ending") return;
      if (run.adapter) {
        const project = await harnessProject(context, harnesses[run.adapter]);
        if (!project || (await project.disabled())) return;
      }
      const host = await inspectProcessBirth(run.pid);
      if (host.state === "unknown") continue;
      if (host.state === "exited" || host.birth !== run.birth) {
        if (run.adapter === "antigravity" && run.status === "idle") {
          await finalizeOnExit(context, store, key).catch(() => {});
        }
        return;
      }
      if (!checked && run.phase === "live" && run.principal) {
        checked = true;
        const binding = await findProjectConfig({ cwd: context.cwd });
        if (
          binding &&
          digest(context.origin().origin, binding.config.projectId, binding.dir) === run.target
        ) {
          const signal = AbortSignal.any([
            context.signal,
            stopped.signal,
            AbortSignal.timeout(70_000),
          ]);
          void backgroundRefresh(
            { ...context, signal },
            binding.config.projectId,
            run.principal,
          ).catch(() => {});
        }
      }
      if (run.adapter === "antigravity" && run.status === "idle") {
        if (run.idleSince && Date.now() - run.idleSince >= abandonedMs) {
          let expired = false;
          await store.locked(async () => {
            const latest = await store.read();
            if (
              !latest ||
              latest.worker !== process.pid ||
              terminal(latest) ||
              latest.phase === "ending"
            ) {
              expired = true;
              return;
            }
            if (
              latest.adapter === "antigravity" &&
              latest.status === "idle" &&
              latest.idleSince &&
              Date.now() - latest.idleSince >= abandonedMs
            ) {
              latest.worker = null;
              await store.save(latest);
              expired = true;
            }
          });
          if (expired) return;
          continue;
        }
        const pendingIdleSync =
          run.phase !== "live" ||
          (run.degraded !== null &&
            (run.degraded !== "scopes-incomplete" || retriedIdleSequence !== run.sequence));
        if (!pendingIdleSync) continue;
      }
      if (run.nextAt > Date.now() && run.nextAt <= Date.now() + interval) continue;
      try {
        await store.locked(async () => {
          const latest = await store.read();
          if (!latest || latest.phase === "ending" || latest.nextAt !== run.nextAt) return;
          const wasIdleScopeRetry =
            latest.adapter === "antigravity" &&
            latest.status === "idle" &&
            latest.degraded === "scopes-incomplete";
          const data = await record(bounded(context), store, key);
          if (wasIdleScopeRetry) retriedIdleSequence = latest.sequence;
          if (data.degraded === "access-denied") throw new RecordingFailure(data.degraded);
        });
      } catch (error) {
        if (error instanceof RecordingFailure || recordingFailure(error) === "access-denied")
          return;
      }
    }
  } finally {
    stopped.abort();
  }
}

async function callback(context: CommandContext) {
  const bytes = await context.readStdin(16384, context.signal);
  let input: HookSignal;
  try {
    input = signalSchema.parse(
      JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes ?? undefined)),
    );
  } catch {
    throw new RecordingFailure("invalid-input");
  }
  return recordSignal(context, input);
}

async function runKey(context: CommandContext, input: AdapterSignal) {
  const binding = await findProjectConfig({ cwd: context.cwd });
  if (!binding) throw new RecordingFailure("missing-binding");
  const worktree = await bindingDirFor({ cwd: binding.dir });
  return digest(worktree, input.harness, input.runId, input.childId);
}

export async function recordSignal(context: CommandContext, input: AdapterSignal) {
  const key = await runKey(context, input);
  const store = await runStore(context.env, key);
  return store.locked(() => record(context, store, key, input));
}

export async function plannedSessionId(context: CommandContext, input: AdapterSignal) {
  const run = await (await runStore(context.env, await runKey(context, input))).read();
  return run && (run.phase === "starting" || run.phase === "live") ? run.sessionId : null;
}

export const hook: CommandDefinition = {
  name: "hook",
  summary: "Record one adapter callback from JSON on stdin",
  description:
    "Use --json for Session identity, briefing and recording health. See docs/cli.md for the adapter contract.",
  examples: ["hivemind hook --json < callback.json"],
  options: {
    watch: {
      type: "string",
      valueName: "digest",
      description: "Internal heartbeat helper for an existing run",
    },
  },
  async run(context) {
    try {
      if (typeof context.options.watch === "string") {
        await watch(context, context.options.watch);
        return { data: {}, human: [] };
      }
      const recorded = await callback(bounded(context));
      const { projectId, ...data } = recorded;
      const usage =
        data.briefing || data.pickup
          ? briefingUsage(
              recorded,
              "hook adapter",
              stringifyForTerminal({ briefing: data.briefing, pickup: data.pickup }),
            )
          : undefined;
      if (data.degraded) context.report.warn(`Hook recording degraded (${data.degraded}).`);
      return { usage, data, human: [JSON.stringify(data)] };
    } catch (error) {
      const degraded = recordingFailure(error);
      context.report.warn(`Hook recording degraded (${degraded}).`);
      return {
        data: { sessionId: null, status: "unavailable", degraded, briefing: null },
        human: [],
      };
    }
  },
};
