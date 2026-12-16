import { spawn } from "node:child_process";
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
import { type CliCall, cliRunner, git, okData } from "./cli-runner";
import { E2E_BASE_URL, e2eDatabaseUrl } from "./e2e-env";
import { coordinationApi, personalOrganizationId, testUsers } from "./support";

const binary = fileURLToPath(new URL("../../../cli/dist/hivemind", import.meta.url));

interface Recording {
  status: string;
  degraded: string | null;
  sessionId: string;
  briefing: {
    complete: { overlaps: boolean };
    overlaps: { sessionId: string; otherSessionId: string }[];
  };
}

test("adapter callbacks, independent helper heartbeats and claim expiry use the real coordination API", async () => {
  test.setTimeout(120_000);
  const pool = new pg.Pool({ connectionString: e2eDatabaseUrl() });
  const home = mkdtempSync(join(tmpdir(), "hivemind-hook-e2e-"));
  const harness = spawn("sleep", ["120"], { stdio: "ignore" });
  try {
    const users = await testUsers(pool);
    const user = await users.saveUser(users.createUser());
    const { token } = await users.login({ userId: user.id });
    const api = await coordinationApi(users, user.id);
    const { id } = await api.createProject(
      await personalOrganizationId(pool, user.id),
      "Hook fixture",
    );
    const plan = await api.createPlan(id, { title: "Long tool" });
    const task = await api.addTask(id, plan.key, "Preserve progress");
    const a: CliCall = { cwd: join(home, "a"), server: E2E_BASE_URL };
    git(home, "init", "-q", "-b", "main", a.cwd);
    writeFileSync(join(a.cwd, ".hivemind.json"), JSON.stringify({ version: 1, projectId: id }));
    git(a.cwd, "add", ".hivemind.json");
    git(a.cwd, "commit", "-qm", "Bind");
    const runner = cliRunner(binary, {
      NODE_ENV: "test",
      HOME: home,
      PATH: process.env.PATH,
      XDG_CONFIG_HOME: home,
      HIVEMIND_TOKEN: token,
    });
    const { secret, projectKey } = okData<{ secret: string; projectKey: { id: string } }>(
      await runner.run(["key", "create", "--name", "fixture", "--json"], a),
    );
    const b: CliCall = {
      cwd: join(home, "b"),
      server: E2E_BASE_URL,
      env: { HIVEMIND_TOKEN: secret },
    };
    git(a.cwd, "worktree", "add", "-q", "--detach", b.cwd);
    for (const call of [a, b]) writeFileSync(join(call.cwd, "shared.ts"), "private diff");
    async function hook(call: CliCall, event: string, sequence: number, runId = "same") {
      const { child, done } = runner.start(["hook", "--json"], call);
      child.stdin.end(
        JSON.stringify({
          harness: "fixture",
          event,
          sequence,
          runId,
          threadId: "shared-thread",
          pid: call === a ? harness.pid : process.pid,
        }),
      );
      return okData<Recording>(await done);
    }
    const [first, duplicate, second] = await Promise.all([
      hook(a, "start", 1),
      hook(a, "start", 1),
      hook(b, "start", 1),
    ]);
    expect(first).toMatchObject({ status: "active", degraded: null });
    expect(duplicate.sessionId).toBe(first.sessionId);
    expect(second).toMatchObject({ status: "active", degraded: null });
    const aId = first.sessionId;
    const bId = second.sessionId;
    expect(aId).not.toBe(bId);
    const sessions = await pool.query(
      "select id, user_id, key_id from agent_session where project_id=$1",
      [id],
    );
    expect(sessions.rows).toEqual(
      expect.arrayContaining([
        { id: aId, user_id: user.id, key_id: null },
        { id: bId, user_id: null, key_id: projectKey.id },
      ]),
    );
    expect(sessions.rows).toHaveLength(2);
    await api.claim(id, task, aId);
    await api.startTask(id, task, aId);
    expect((await hook(a, "stop", 3)).status).toBe("idle");
    expect((await hook(a, "activity", 2)).status).toBe("idle");
    const resumed = await hook(a, "resume", 4);
    expect(resumed).toMatchObject({
      sessionId: aId,
      status: "active",
      briefing: { complete: { overlaps: true } },
    });
    expect(resumed.briefing.overlaps).toHaveLength(1);
    const dir = join(home, "hivemind", "runs");
    const file = join(
      dir,
      readdirSync(dir).find(
        (name) =>
          name.endsWith(".json") &&
          JSON.parse(readFileSync(join(dir, name), "utf8")).sessionId === aId,
      ) as string,
    );
    const local = () =>
      JSON.parse(readFileSync(file, "utf8")) as { nextAt: number; worker: number };
    const lease = async () =>
      (
        await pool.query(
          "select claimed_by_session_id, status, lease_expires_at > clock_timestamp() + interval '290 seconds' as renewed from task where id=$1",
          [task],
        )
      ).rows[0];
    const advance = async (minutes: number) => {
      await pool.query(
        "update agent_session set last_heartbeat_at=last_heartbeat_at - $1 * interval '1 minute' where id=$2",
        [minutes, aId],
      );
      await pool.query(
        "update task set lease_expires_at=lease_expires_at - $1 * interval '1 minute' where id=$2",
        [minutes, task],
      );
    };
    writeFileSync(join(a.cwd, "during-tool.ts"), "another private diff");
    for (let minute = 0; minute < 6; minute++) {
      await advance(1);
      expect(await lease()).toMatchObject({ renewed: false });
      const state = local();
      expect(state.nextAt - Date.now()).toBeGreaterThan(45000);
      writeFileSync(`${file}.tmp`, JSON.stringify({ ...state, nextAt: state.nextAt - 60000 }), {
        mode: 0o600,
      });
      renameSync(`${file}.tmp`, file);
      await expect
        .poll(async () => !existsSync(`${file}.lock`) && (await lease()).renewed, {
          timeout: 10000,
        })
        .toBe(true);
      expect(await lease()).toMatchObject({ claimed_by_session_id: aId, status: "in_progress" });
    }
    const scopes = okData<{ items: { value: string }[] }>(
      await runner.run(["scope", "list", "--session", aId, "--json"], a),
    );
    expect(scopes.items.map((s) => s.value)).toContain("during-tool.ts");
    okData(
      await runner.run(
        [
          "checkpoint",
          "--session",
          aId,
          "--outcome",
          "Partial parser",
          "--remaining",
          "Fixtures",
          "--next",
          "Run tests",
          "--json",
        ],
        a,
      ),
    );
    const worker = local().worker;
    harness.kill();
    await once(harness, "exit");
    await expect
      .poll(() => {
        try {
          process.kill(worker, 0);
          return false;
        } catch {
          return true;
        }
      })
      .toBe(true);
    await advance(5);
    const session = async () =>
      api.call<{ status: string }>("GET", `/projects/${id}/sessions/${aId}`);
    expect((await session()).status).toBe("stale");
    expect((await hook(b, "resume", 2)).briefing).toMatchObject({
      stale: [
        {
          id: aId,
          status: "stale",
          checkpoint: expect.stringContaining("Partial parser"),
          expiresAt: expect.any(String),
          summary: "unknown",
        },
      ],
    });
    okData(await runner.run(["task", "claim", task, "--session", bId, "--json"], b));
    await api.heartbeat(id, aId);
    expect(await lease()).toMatchObject({ claimed_by_session_id: bId, status: "in_progress" });
    await pool.query(
      "update agent_session set last_heartbeat_at=clock_timestamp() - interval '30 minutes' where id=$1",
      [aId],
    );
    expect((await session()).status).toBe("abandoned");
    expect((await hook(a, "resume", 5)).status).toBe("abandoned");
    expect((await hook(b, "resume", 3)).briefing).toMatchObject({
      handoffs: [
        {
          id: aId,
          status: "abandoned",
          checkpoint: expect.stringContaining("Evidence: unknown"),
          summary: "unknown",
        },
      ],
    });
    await hook(b, "activity", 4);
    expect((await hook(b, "idle", 5)).status).toBe("idle");
    expect(await lease()).toMatchObject({ claimed_by_session_id: bId, status: "in_progress" });
    for (const reply of await Promise.all([
      hook(b, "end", 6),
      hook(b, "end", 6),
      hook(b, "resume", 2),
    ]))
      expect(reply.sessionId).toBe(bId);
    expect(await lease()).toMatchObject({ claimed_by_session_id: null, status: "in_progress" });
    const shown = okData<{
      session: { status: string; summary: string };
      events: { items: { type: string }[] };
    }>(await runner.run(["session", "show", bId, "--json"], a));
    expect(shown.session.status).toBe("ended");
    expect(shown.session.summary).toContain("Evidence: unknown");
    expect(shown.session.summary).toContain(task);
    expect(shown.session.summary).toContain("1 activity");
    expect(shown.events.items.filter((e) => e.type === "session.ended")).toHaveLength(1);
    okData(await runner.run(["key", "revoke", projectKey.id, "--json"], a));
    expect((await hook(b, "start", 1, "revoked")).degraded).toBe("access-denied");
  } finally {
    harness.kill();
    await pool.end();
    rmSync(home, { recursive: true, force: true });
  }
});
