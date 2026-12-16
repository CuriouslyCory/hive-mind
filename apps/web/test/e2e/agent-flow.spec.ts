import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { availableBacklogSchema } from "@hivemind/contract";
import { expect, test } from "@playwright/test";
import pg from "pg";
import { cliRunner, failure, git, okData } from "./cli-runner";
import { E2E_BASE_URL, e2eDatabaseUrl } from "./e2e-env";
import { coordinationApi, personalOrganizationId, testUsers } from "./support";

for (const harness of ["codex", "claude-code", "antigravity"]) {
  test(`${harness} reports ordinary work and only picks up an explicit assignment`, async () => {
    test.setTimeout(90000);
    const pool = new pg.Pool({ connectionString: e2eDatabaseUrl() });
    const home = mkdtempSync(join(tmpdir(), "agent-flow-"));
    try {
      const users = await testUsers(pool);
      const user = await users.saveUser(users.createUser());
      const { token } = await users.login({ userId: user.id });
      const api = await coordinationApi(users, user.id);
      const { id } = await api.createProject(
        await personalOrganizationId(pool, user.id),
        "Agent flow",
      );
      const cwd = join(home, "work");
      git(home, "init", "-q", "-b", "main", cwd);
      writeFileSync(join(cwd, ".hivemind.json"), JSON.stringify({ version: 1, projectId: id }));
      const runner = cliRunner(
        fileURLToPath(new URL("../../../cli/dist/hivemind", import.meta.url)),
        {
          NODE_ENV: "test",
          HOME: home,
          XDG_CONFIG_HOME: home,
          PATH: process.env.PATH,
          HIVEMIND_TOKEN: token,
        },
      );
      const call = { cwd, server: E2E_BASE_URL };
      const run = async (...args: string[]) => okData(await runner.run([...args, "--json"], call));
      async function fire(thread: string, event: string, metadata: unknown = {}, prompt?: string) {
        const { child, done } = runner.start(
          ["harness", "callback", harness, "--pid", String(process.pid)],
          call,
        );
        const identity =
          harness === "antigravity"
            ? {
                hookEventName: event === "UserPromptSubmit" ? "PreInvocation" : event,
                conversationId: thread,
                invocationNum: 0,
              }
            : { hook_event_name: event, session_id: thread };
        child.stdin.end(
          JSON.stringify({
            ...identity,
            hivemind: metadata,
            ...(harness === "antigravity" ? { lastUserInput: prompt } : { prompt }),
          }),
        );
        const result = await done;
        expect(result.status, result.stderr).toBe(0);
        const reply = JSON.parse(result.stdout);
        return String(
          reply.hookSpecificOutput?.additionalContext ??
            reply.injectSteps?.at(-1)?.systemMessage.systemMessage ??
            "",
        );
      }
      const apply = async (revision: number, change: unknown) =>
        run(
          "backlog",
          "apply",
          "--expected-revision",
          String(revision),
          "--change",
          JSON.stringify(change),
        );
      await run("pad", "create", "results", "--title", "Results", "--pin");
      writeFileSync(
        join(cwd, ".hivemind.routes.json"),
        JSON.stringify({ projectId: id, checkpoint: ["results"] }),
      );
      await apply(0, { op: "phase", key: "now", title: "Now" });
      await apply(1, {
        op: "importIssue",
        key: "ship",
        title: "Ship",
        source: {
          repository: "example/app",
          number: 61,
          state: "open",
          checkedAt: new Date().toISOString(),
        },
        phase: "now",
        rationale: "Release",
      });
      await apply(2, {
        op: "importIssue",
        key: "other",
        title: "Other",
        phase: "now",
        rationale: "Independent",
      });
      const show = async () =>
        availableBacklogSchema.parse(await run("backlog", "show")).phases[0]?.entries[0]?.steps;
      const ordinary = await fire(
        "research",
        "UserPromptSubmit",
        {},
        "Investigate ship/plan and #61",
      );
      expect(ordinary).toContain("Project work (research)");
      expect((await show())?.[0]?.claim).toBeNull();
      const copied = await fire(
        "copy",
        "UserPromptSubmit",
        {},
        "Here is the copied brief:\nPick up the next item",
      );
      expect(copied).not.toContain("Picked up ");
      expect((await show())?.[0]?.claim).toBeNull();
      const assigned = await fire("planner", "UserPromptSubmit", {}, "Please plan issue #61.");
      expect(await fire("planner", "UserPromptSubmit", {}, "Please plan issue #61.")).toContain(
        "Picked up ship/plan",
      );
      expect(assigned).toContain("Picked up ship/plan");
      const session = assigned.match(/hive-mind Session ([a-f0-9-]{36})/)?.[1];
      if (!session) throw new Error("Missing Session");
      expect((await show())?.[0]).toMatchObject({
        claim: { sessionId: session },
        status: "in_progress",
      });
      const conflict = await fire(
        "collision",
        "UserPromptSubmit",
        {
          assignment: { id: crypto.randomUUID(), target: "ship/plan" },
        },
        "Pick up the next item",
      );
      expect(conflict).toContain(`Held by ${session}`);
      await fire("planner", "Stop");
      expect((await show())?.[0]?.status).toBe("in_progress");
      const task = (await show())?.[0]?.taskId;
      if (!task) throw new Error("Missing Task");
      const finish = async (holder: string) =>
        runner.run(["task", "done", task, "--session", holder, "--json"], call);
      expect(failure(await finish(session), 2).code).toBe("CONFLICT");
      const evidence = "https://github.com/example/app/issues/61#issuecomment-42";
      const report = [
        "checkpoint",
        "--session",
        session,
        "--step",
        "ship/plan",
        "--outcome",
        "Proposed rollout",
        "--evidence",
        evidence,
        "--remaining",
        "Implementation",
        "--next",
        "Ask release lead",
        "--decision",
        "Use staged rollout",
      ];
      await run(...report, "--avoided", "exploration");
      await run(...report);
      const usage = await run(
        "usage",
        "--session",
        session,
        "--input-rate",
        "2",
        "--output-rate",
        "10",
      );
      expect(usage).toMatchObject({
        projectId: id,
        sessionId: session,
        rows: [
          {
            source: "checkpoint",
            measurements: 2,
            reportTokens: expect.any(Number),
            reportedExplorationsAvoided: 1,
          },
          { source: "hook prompt", measurements: 2, reportTokens: 0 },
        ],
        totals: { measurements: 4, reportedExplorationsAvoided: 1 },
      });
      const totals = usage.totals as { contextTokens: number; reportTokens: number };
      expect(totals.contextTokens).toBeGreaterThan(totals.reportTokens);
      expect(totals.reportTokens).toBeGreaterThan(0);
      expect(usage.estimatedCostUsd).toBe(
        (2 * totals.contextTokens + 10 * totals.reportTokens) / 1_000_000,
      );
      expect(JSON.stringify(usage)).not.toContain("Proposed rollout");
      expect(await run("pad", "show", "results")).toMatchObject({
        notes: {
          items: [
            {
              actorSessionId: session,
              links: [
                { kind: "session", sessionId: session },
                { kind: "task" },
                { kind: "url", url: evidence },
              ],
            },
          ],
        },
      });
      expect((await show())?.[0]).toMatchObject({ status: "in_progress", evidence: [evidence] });
      const other = conflict.match(/hive-mind Session ([a-f0-9-]{36})/)?.[1];
      if (!other) throw new Error("Missing competing Session");
      expect(failure(await finish(other), 2).code).toBe("CONFLICT");
      okData(await finish(session));
      if (harness !== "antigravity") await fire("planner", "SessionEnd");
      const fresh = await fire("fresh", "UserPromptSubmit", {}, "Pick up the next item");
      expect(fresh).toContain("Picked up other/plan");
      expect(fresh).toContain("Use staged rollout");
      expect(fresh).toContain("Approve the proposed plan");
      expect(fresh).toContain("Proposed rollout");
      expect((await show())?.[1]?.ready).toBe(false);
      const next = fresh.match(/hive-mind Session ([a-f0-9-]{36})/)?.[1];
      if (!next) throw new Error("Missing next Session");
      await run(
        "checkpoint",
        "--session",
        next,
        "--step",
        "other/plan",
        "--blocker",
        "Waiting for review",
        "--owner",
        "Release lead",
      );
      const waiting = await fire("reader", "SessionStart");
      expect(waiting).toContain("Waiting for review (owner: Release lead)");
      expect(waiting).toContain("Evidence: unknown");
    } finally {
      await pool.end();
      rmSync(home, { force: true, recursive: true, maxRetries: 4 });
    }
  });
}
