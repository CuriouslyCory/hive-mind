import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

test("installed Codex and Claude Code hooks share Scopes between worktrees and update the live dashboard", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const pool = new pg.Pool({ connectionString: e2eDatabaseUrl() });
  const home = mkdtempSync(join(tmpdir(), "harness-e2e-"));
  const users = await testUsers(pool);
  const { user, context, page } = await signedInPage(browser, users);
  try {
    const api = await coordinationApi(users, user.id);
    const project = await api.createProject(
      await personalOrganizationId(pool, user.id),
      "Harness hooks",
    );
    const { token } = await users.login({ userId: user.id });
    const env = {
      NODE_ENV: "test" as const,
      HOME: home,
      XDG_CONFIG_HOME: home,
      PATH: `${fileURLToPath(new URL("../../../cli/dist", import.meta.url))}:${process.env.PATH}`,
      HIVEMIND_TOKEN: token,
      HIVEMIND_URL: E2E_BASE_URL,
    };
    const a = join(home, "a");
    const b = join(home, "b");
    git(home, "init", "-q", "-b", "main", a);
    writeFileSync(join(a, ".hivemind.json"), JSON.stringify({ version: 1, projectId: project.id }));
    for (const harness of ["codex", "claude-code"])
      execFileSync("hivemind", ["harness", "install", harness], { env, cwd: a });
    git(a, "add", ".");
    git(a, "commit", "-qm", "Bind and install");
    git(a, "worktree", "add", "-q", "--detach", b);
    for (const cwd of [a, b]) writeFileSync(join(cwd, "shared.ts"), "private diff");
    const envFile = join(home, "claude-env.sh");
    function fire(cwd: string, event: string) {
      const file = cwd === a ? [".codex", "hooks.json"] : [".claude", "settings.json"];
      const config = JSON.parse(readFileSync(join(cwd, ...file), "utf8"));
      const command = config.hooks[event][0].hooks[0].command;
      const response = JSON.parse(
        execFileSync("/bin/sh", ["-c", command], {
          cwd,
          env: { ...env, CLAUDE_ENV_FILE: envFile },
          encoding: "utf8",
          timeout: 10000,
          input: JSON.stringify({ session_id: "same", hook_event_name: event, source: "startup" }),
        }),
      );
      expect(response.systemMessage).toBeUndefined();
      return response.hookSpecificOutput?.additionalContext;
    }
    await openLive(page, `/projects/${project.id}`);
    const rows = page
      .getByRole("table", { name: /Live Sessions/ })
      .getByRole("row")
      .filter({ hasText: / thread / });
    const first = fire(a, "SessionStart");
    await expect(rows).toHaveCount(1);
    const second = fire(b, "SessionStart");
    const firstId = first.match(/hive-mind Session ([a-f0-9-]{36})/)?.[1];
    expect(firstId).toBeTruthy();
    expect(second).toContain(firstId);
    expect(second).toContain("shared.ts");
    const secondId = second.match(/hive-mind Session ([a-f0-9-]{36})/)?.[1];
    expect(readFileSync(envFile, "utf8")).toBe(`export HIVEMIND_SESSION=${secondId}\n`);
    await expect(rows.filter({ hasText: "claude-code thread" })).toHaveCount(1);
    await expect(rows).toHaveCount(2);
    fire(a, "Stop");
    fire(b, "Interrupt");
    await expect(rows).toHaveCount(2);
    fire(a, "SessionEnd");
    await expect(rows).toHaveCount(1);
    fire(b, "SessionEnd");
    await expect(rows).toHaveCount(0);
  } finally {
    await context.close();
    await pool.end();
    rmSync(home, { force: true, recursive: true });
  }
});
