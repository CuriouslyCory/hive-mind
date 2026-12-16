import { relative, sep } from "node:path";
import { HEARTBEAT_INTERVAL_SECONDS } from "@hivemind/contract";
import type { ApiSession, HivemindApi } from "../client.ts";
import { buildManifest, uploadCollection } from "../collection.ts";
import type { CommandContext } from "../command.ts";
import { isCliError } from "../errors.ts";
import { collectTouchedPaths, gitMetadata } from "../git.ts";
import { redact } from "../redact.ts";
import { processBirth } from "./process.ts";
import { publish } from "./routing.ts";
import type { Run, RunStore } from "./state.ts";

export const interval = HEARTBEAT_INTERVAL_SECONDS * 1000;

async function collect(
  context: CommandContext,
  api: HivemindApi,
  projectId: string,
  sessionId: string,
  collectionId: string,
) {
  const touched = await collectTouchedPaths(context.cwd, context.env, context.signal);
  if (!touched.available || "failure" in touched) return false;
  const subdir = relative(touched.root, context.cwd).split(sep).join("/");
  if (subdir.startsWith("../") || subdir === "..") return false;
  const { selection } = touched;
  if (subdir) selection.paths = selection.paths.filter((path) => path.startsWith(`${subdir}/`));
  const safe = selection.paths.filter((path) => redact(path) === path);
  const manifest = await buildManifest({
    paths: safe,
    omittedPathCount: selection.omittedPathCount + selection.paths.length - safe.length,
  });
  const result = await uploadCollection(api, { projectId, sessionId, collectionId }, manifest);
  return !result.error && result.collection?.scopeComplete === true;
}

async function finalSummary(api: HivemindApi, projectId: string, session: ApiSession, run: Run) {
  const [claims, scopes] = await Promise.all([
    api.listSessionClaims(projectId, session.id, { limit: 10 }),
    api.listSessionScopes(projectId, session.id, { source: "touched", limit: 100 }),
  ]);
  const focus = new Set(claims.items.map((t) => t.id));
  if (session.attachedTaskId) focus.add(session.attachedTaskId);
  const lines = [
    session.checkpoint ??
      "Outcome: unknown. Evidence: unknown. Remaining work: unknown. Next action: inspect the Session and verify changes before continuing.",
    `Observed ${run.activities} activity callback${run.activities === 1 ? "" : "s"} and ${scopes.items.length} recorded touched path${scopes.items.length === 1 ? "" : "s"}${session.scopeComplete ? "" : " (coverage incomplete)"}.`,
    `Open claims or attached focus: ${[session.attachedPlanKey, ...focus].filter(Boolean).join(", ") || "none"}${claims.nextCursor ? " (more claims omitted)" : ""}.`,
  ];
  return lines.join("\n");
}

export async function synchronize(
  context: CommandContext,
  store: RunStore,
  run: Run,
  api: HivemindApi,
  projectId: string,
  fresh: boolean,
) {
  const { sessionId } = run;
  let session: ApiSession | undefined;
  if (!fresh) {
    try {
      session = await api.getSession(projectId, sessionId);
      run.confirmed = true;
    } catch (error) {
      if (!isCliError(error) || error.code !== "NOT_FOUND") throw error;
      if (run.phase === "ending" && !run.confirmed) {
        await api.getProject(projectId);
        run.phase = "ignored";
        run.degraded = null;
        return;
      }
      if (run.phase !== "starting") throw error;
    }
  }
  if (
    session?.status === "ended" ||
    (session?.status === "abandoned" && (run.phase !== "ending" || session.summary !== null))
  ) {
    run.phase = session.status;
    run.degraded = null;
    return;
  }
  if (run.phase === "ending" && session) {
    if (!run.summary) {
      run.summary = await finalSummary(api, projectId, session, run);
      await store.save(run);
    }
    const result = await api.endSession(projectId, { sessionId, summary: run.summary });
    run.phase = result.session.status === "abandoned" ? "abandoned" : "ended";
    run.degraded = null;
    return;
  }
  if ((await processBirth(run.pid)) !== run.birth) throw new Error("Harness exited");
  context.signal.throwIfAborted();
  if (!session) {
    session = (
      await api.startSession(projectId, { sessionId, agent: run.agent, intent: run.intent })
    ).session;
    run.confirmed = true;
  }
  if (run.phase === "starting") run.nextAt = 0;
  run.phase = "live";
  const remaining = run.nextAt - Date.now();
  if (remaining > 0 && remaining <= interval && session.status === run.status) {
    run.degraded = session.scopeComplete ? null : "scopes-incomplete";
    return;
  }
  run.degraded = null;
  if ((await processBirth(run.pid)) !== run.birth) throw new Error("Harness exited");
  run.nextAt = Date.now() + interval;
  await store.save(run);
  const beat = await api.heartbeatSession(projectId, { sessionId, status: run.status });
  const complete = await collect(context, api, projectId, sessionId, beat.collectionId);
  const git = await gitMetadata(context.cwd, context.env);
  const gitBranch = git.branch && redact(git.branch) === git.branch ? git.branch : null;
  let gitCommit = git.commit;
  if (git.commit && session.gitCommit && git.commit !== session.gitCommit) {
    try {
      await publish(api, context.cwd, projectId, sessionId, { kind: "commit", hash: git.commit });
    } catch {
      run.degraded = "delivery-failed";
      gitCommit = session.gitCommit;
    }
  }
  const intent = run.pendingFocus && session.intent !== run.intent ? run.intent : undefined;
  if (
    intent ||
    gitBranch !== session.gitBranch ||
    gitCommit !== session.gitCommit ||
    run.activities !== (session.activityCount ?? 0)
  ) {
    await api.updateSession(projectId, {
      sessionId,
      intent,
      gitBranch,
      gitCommit,
      activityCount: run.activities,
    });
  }
  run.pendingFocus = undefined;
  if (!complete) run.degraded ??= "scopes-incomplete";
  if (beat.previousStatus === "stale" || beat.releasedClaims.items.length)
    run.degraded = "check-expired-claims";
}
