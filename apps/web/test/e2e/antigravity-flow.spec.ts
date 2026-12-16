import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import pg from "pg";
import { git } from "./cli-runner";
import { E2E_BASE_URL, e2eDatabaseUrl } from "./e2e-env";
import {
  coordinationApi,
  openLive,
  personalOrganizationId,
  signedInPage,
  testUsers,
} from "./support";

test("installed Antigravity hooks coordinate alongside Codex with quiet-tool renewal and supervised exit", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const pool = new pg.Pool({ connectionString: e2eDatabaseUrl() });
  const home = mkdtempSync(join(tmpdir(), "antigravity-e2e-"));
  const agyHolder = spawn("sleep", ["120"], { stdio: "ignore" });
  const users = await testUsers(pool);
  const { user, context, page } = await signedInPage(browser, users);
  try {
    const api = await coordinationApi(users, user.id);
    const project = await api.createProject(
      await personalOrganizationId(pool, user.id),
      "Antigravity and Codex hooks",
    );
    const plan = await api.createPlan(project.id, { title: "Cross-harness coordination" });
    const taskId = await api.addTask(project.id, plan.key, "Hold lease during quiet tool");
    const { token } = await users.login({ userId: user.id });
    const env = {
      NODE_ENV: "test" as const,
      HOME: home,
      XDG_CONFIG_HOME: home,
      PATH: `${fileURLToPath(new URL("../../../cli/dist", import.meta.url))}:${process.env.PATH}`,
      HIVEMIND_TOKEN: token,
      HIVEMIND_URL: E2E_BASE_URL,
    };
    const codexTree = join(home, "codex");
    const agyTree = join(home, "antigravity");
    git(home, "init", "-q", "-b", "main", codexTree);
    writeFileSync(
      join(codexTree, ".hivemind.json"),
      JSON.stringify({ version: 1, projectId: project.id }),
    );
    execFileSync("hivemind", ["harness", "install", "codex"], { env, cwd: codexTree });
    execFileSync("hivemind", ["harness", "install", "antigravity"], { env, cwd: codexTree });
    git(codexTree, "add", ".");
    git(codexTree, "commit", "-qm", "Bind and install both harnesses");
    git(codexTree, "worktree", "add", "-q", "--detach", agyTree);
    for (const dir of [codexTree, agyTree]) writeFileSync(join(dir, "shared.ts"), "private diff");

    function fireCodex(event: string) {
      const config = JSON.parse(readFileSync(join(codexTree, ".codex", "hooks.json"), "utf8"));
      const command = config.hooks[event][0].hooks[0].command;
      const response = JSON.parse(
        execFileSync("/bin/sh", ["-c", command], {
          cwd: codexTree,
          env,
          encoding: "utf8",
          timeout: 10000,
          input: JSON.stringify({
            session_id: "codex-e2e-session",
            hook_event_name: event,
            source: "startup",
          }),
        }),
      );
      expect(response.systemMessage).toBeUndefined();
      return response.hookSpecificOutput?.additionalContext as string | undefined;
    }

    function fireAntigravity(event: string, extra: Record<string, unknown> = {}) {
      const config = JSON.parse(readFileSync(join(agyTree, ".agents", "hooks.json"), "utf8"));
      const entry = config.hivemind[event];
      const command = (
        event === "PostToolUse" ? entry[0].hooks[0].command : entry[0].command
      ).replace('"$PPID"', String(agyHolder.pid));
      const response = JSON.parse(
        execFileSync("/bin/sh", ["-c", command], {
          cwd: join(agyTree, ".agents"),
          env,
          encoding: "utf8",
          timeout: 10000,
          input: JSON.stringify({
            hookEventName: event,
            conversationId: "agy-e2e-conv",
            rootConversationId: "agy-e2e-conv",
            cwd: agyTree,
            workspacePaths: [agyTree],
            ...extra,
          }),
        }),
      );
      return response.injectSteps?.[0]?.systemMessage?.systemMessage as string | undefined;
    }

    await openLive(page, `/projects/${project.id}`);
    const codexRows = page
      .getByRole("table", { name: /Live Sessions/ })
      .getByRole("row")
      .filter({ hasText: "codex thread" });
    const agyRows = page
      .getByRole("table", { name: /Live Sessions/ })
      .getByRole("row")
      .filter({ hasText: "antigravity thread" });

    const codexBriefing = fireCodex("SessionStart");
    const codexId = codexBriefing?.match(/hive-mind Session ([a-f0-9-]{36})/)?.[1];
    expect(codexId).toBeTruthy();
    await expect(codexRows).toHaveCount(1);

    const agyBriefing = fireAntigravity("SessionStart");
    const agyId = agyBriefing?.match(/hive-mind Session ([a-f0-9-]{36})/)?.[1];
    expect(agyId).toBeTruthy();
    expect(agyId).not.toBe(codexId);
    expect(agyBriefing).toContain(codexId as string);
    expect(agyBriefing).toContain("shared.ts");
    await expect(agyRows).toHaveCount(1);

    await api.claim(project.id, taskId, agyId as string);
    await api.startTask(project.id, taskId, agyId as string);

    const runsDir = join(home, "hivemind", "runs");
    const runFile = join(
      runsDir,
      readdirSync(runsDir).find(
        (name) =>
          name.endsWith(".json") &&
          JSON.parse(readFileSync(join(runsDir, name), "utf8")).sessionId === agyId,
      ) as string,
    );
    const lease = async () =>
      (
        await pool.query(
          "select claimed_by_session_id, lease_expires_at > clock_timestamp() + interval '290 seconds' as renewed from task where id=$1",
          [taskId],
        )
      ).rows[0];
    await pool.query(
      "update agent_session set last_heartbeat_at=last_heartbeat_at - interval '1 minute' where id=$1",
      [agyId],
    );
    await pool.query(
      "update task set lease_expires_at=lease_expires_at - interval '1 minute' where id=$1",
      [taskId],
    );
    expect(await lease()).toMatchObject({ renewed: false });
    const state = JSON.parse(readFileSync(runFile, "utf8")) as { nextAt: number };
    writeFileSync(`${runFile}.tmp`, JSON.stringify({ ...state, nextAt: state.nextAt - 60000 }), {
      mode: 0o600,
    });
    renameSync(`${runFile}.tmp`, runFile);
    await expect
      .poll(async () => !existsSync(`${runFile}.lock`) && (await lease()).renewed, {
        timeout: 10000,
      })
      .toBe(true);
    expect(await lease()).toMatchObject({ claimed_by_session_id: agyId });

    fireAntigravity("PostToolUse", { stepIdx: 3, toolCall: { id: "toolu_e2e" } });
    fireAntigravity("Stop", {
      executionNum: 0,
      terminationReason: "NO_TOOL_CALL",
      fullyIdle: true,
    });
    await expect(agyRows).toHaveCount(1);

    agyHolder.kill();
    await once(agyHolder, "exit");
    await expect(agyRows).toHaveCount(0, { timeout: 10_000 });
    const ended = await api.call<{ status: string; summary: string }>(
      "GET",
      `/projects/${project.id}/sessions/${agyId}`,
    );
    expect(ended.status).toBe("ended");
    expect(ended.summary).toContain("1 activity callback");

    fireCodex("SessionEnd");
    await expect(codexRows).toHaveCount(0);
  } finally {
    agyHolder.kill("SIGKILL");
    await context.close();
    await pool.end();
    rmSync(home, { force: true, recursive: true });
  }
});
