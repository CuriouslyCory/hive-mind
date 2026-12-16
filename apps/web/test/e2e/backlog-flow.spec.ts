import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  availableBacklogSchema,
  backlogHistorySchema,
  pickupSchema,
  recommendationsSchema,
} from "@hivemind/contract";
import { expect, test } from "@playwright/test";
import pg from "pg";
import { cliRunner, failure, okData } from "./cli-runner";
import { E2E_BASE_URL, e2eDatabaseUrl } from "./e2e-env";
import { coordinationApi, personalOrganizationId, testUsers } from "./support";

test("a CLI planning handoff survives reorder, replay and reopening", async () => {
  const pool = new pg.Pool({ connectionString: e2eDatabaseUrl() });
  const home = mkdtempSync(join(tmpdir(), "hivemind-backlog-"));
  try {
    const users = await testUsers(pool);
    const user = await users.saveUser(users.createUser());
    const { token } = await users.login({ userId: user.id });
    const api = await coordinationApi(users, user.id);
    const { id } = await api.createProject(await personalOrganizationId(pool, user.id), "Backlog");
    const session = await api.startSession(id, { agent: "codex", intent: "Plan the release" });
    const runner = cliRunner(
      fileURLToPath(new URL("../../../cli/dist/hivemind", import.meta.url)),
      { NODE_ENV: "test", HOME: home, PATH: process.env.PATH, HIVEMIND_TOKEN: token },
    );
    const run = (...args: string[]) =>
      runner.run([...args, "--project", id, "--json"], { cwd: home, server: E2E_BASE_URL });
    const show = async () => availableBacklogSchema.parse(okData(await run("backlog", "show")));
    const apply = async (revision: number, change: unknown) =>
      okData(
        await run(
          "backlog",
          "apply",
          "--expected-revision",
          String(revision),
          "--change",
          JSON.stringify(change),
        ),
      );
    const task = (action: string, taskId: string) =>
      run("task", action, taskId, "--session", session);
    await apply(0, { op: "phase", key: "now", title: "Now" });
    await apply(1, { op: "phase", key: "later", title: "Later" });
    const source = {
      repository: "Example/App",
      number: 58,
      checkedAt: "2026-11-01T00:00:00Z",
      state: "open",
    };
    const issue = {
      op: "importIssue",
      key: "ship",
      title: "Ship",
      phase: "now",
      rationale: "Release blocker",
      source,
    };
    await apply(2, issue);
    await apply(3, {
      op: "template",
      key: "check",
      steps: [
        { key: "verify", brief: "Check docs", finish: "Link the review", scopes: ["docs/**"] },
      ],
    });
    await apply(4, {
      ...issue,
      key: "docs",
      template: "check",
      title: "Review",
      source: { ...source, number: 59, state: "closed" },
    });
    await apply(5, {
      ...issue,
      key: "local",
      phase: "later",
      title: "Follow-up",
      source: undefined,
    });
    const [plan, implement] = (await show()).phases[0]?.entries[0]?.steps ?? [];
    if (!plan || !implement) throw new Error("Missing default steps");
    expect(failure(await task("claim", implement.taskId), 2).code).toBe("CONFLICT");
    okData(await task("claim", plan.taskId));
    okData(await task("start", plan.taskId));
    expect(failure(await task("done", plan.taskId), 2).code).toBe("CONFLICT");
    const url = "https://github.com/example/app/issues/58#issuecomment-42";
    await apply(6, { op: "evidence", key: "ship", stepKey: "plan", url });
    okData(await task("done", plan.taskId));
    const handoff = await show();
    const completed = handoff.phases[0]?.entries[0]?.steps[0];
    expect(completed).toMatchObject({
      taskId: plan.taskId,
      status: "done",
      claim: null,
      evidence: [url],
    });
    expect(handoff.phases[0]?.entries[0]?.steps[1]).toMatchObject({
      ready: false,
      waiting: "decision: Approve the proposed plan",
    });
    expect(handoff.phases[0]?.entries[1]).toMatchObject({
      source: { state: "closed" },
      steps: [{ ready: true, status: "todo" }],
    });
    expect(failure(await task("claim", implement.taskId), 2).code).toBe("CONFLICT");
    await apply(7, { op: "move", key: "ship", phase: "later", position: 2 });
    await apply(8, {
      op: "refresh",
      key: "ship",
      title: "Closed",
      source: { ...source, state: "closed", checkedAt: "2026-11-02T00:00:00Z" },
    });
    await apply(9, {
      op: "refresh",
      key: "ship",
      title: "Reopened",
      source: { ...source, checkedAt: "2026-11-03T00:00:00Z" },
    });
    expect(await apply(2, issue)).toEqual({ revision: 10, changed: false });
    const reopened = (await show()).phases[1]?.entries[1];
    expect(reopened?.steps[0]).toEqual(completed);
    expect(reopened?.source?.url).toBe("https://github.com/example/app/issues/58");
    expect(reopened?.source?.state).toBe("open");
    await apply(10, { op: "resolve", key: "ship", stepKey: "implement", url });
    const audit = backlogHistorySchema.parse(
      okData(await run("backlog", "history", "--revision", "11")),
    );
    expect(audit).toMatchObject({ op: "resolve", actor: { kind: "user", userId: user.id } });
    expect((await show()).phases[1]?.entries[1]?.steps[1]).toMatchObject({
      ready: true,
      resolution: { userId: user.id, revision: 11, url },
    });
    const ranked = recommendationsSchema.parse(
      okData(await run("backlog", "recommend", "--limit", "2")),
    );
    expect(ranked.recommendations).toHaveLength(2);
    expect(ranked.recommendations[0]).toMatchObject({
      ref: "docs/verify",
      external: "stale",
      entry: { source: { state: "closed" } },
    });
    const requestId = crypto.randomUUID();
    const pickup = async () =>
      pickupSchema.parse(
        okData(
          await run("backlog", "pickup", "ship/implement", "--session", session, "--id", requestId),
        ),
      );
    expect(await pickup()).toMatchObject({
      replayed: false,
      picked: {
        ref: "ship/implement",
        prerequisites: [{ ref: "ship/plan", evidence: [url] }],
        step: { status: "in_progress", claim: { sessionId: session } },
      },
    });
    expect(await pickup()).toMatchObject({ replayed: true, picked: { ref: "ship/implement" } });
    expect(okData(await run("backlog", "pickup", "--session", session))).toMatchObject({
      picked: { ref: "docs/verify" },
    });
  } finally {
    await pool.end();
    rmSync(home, { recursive: true, force: true });
  }
});
