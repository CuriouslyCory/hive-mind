import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import fixtures from "./fixtures/claude-code/events.json" with { type: "json" };
import { json, runAsync, shippedBinary } from "./helpers/binaries.ts";
import { type FakeBackend, ORG_A, startFakeBackend, USER_TOKEN } from "./helpers/fake-backend.ts";
import { gitFixture } from "./helpers/git-fixture.ts";

type Surface = keyof typeof fixtures.events;
type HookOutput = {
  systemMessage?: string;
  hookSpecificOutput?: { hookEventName: string; additionalContext: string };
};

let api: FakeBackend;
let cwd: string;
let home: string;
let settings: string;
let envFile: string;
beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "claude-hooks-"));
  api = await startFakeBackend();
  cwd = gitFixture(home).origin(
    { "a.ts": "original" },
    { projectId: api.addProject(ORG_A.id, "claude").id },
  ).work;
  settings = join(cwd, ".claude", "settings.json");
  envFile = join(home, "session-env.sh");
});
afterEach(async () => {
  await api.close();
  rmSync(home, { force: true, recursive: true });
});

function call(args: string[], input?: string, dir = cwd, token = USER_TOKEN) {
  return runAsync(shippedBinary(), ["harness", ...args, "--server", api.origin], {
    cwd: dir,
    env: {
      HOME: home,
      XDG_CONFIG_HOME: home,
      HIVEMIND_TOKEN: token,
      HIVEMIND_SESSION: fixtures.secret,
      CLAUDE_ENV_FILE: envFile,
    },
    input,
    timeout: 9000,
  });
}
async function manage(action: string, ...args: string[]) {
  const result = await call([action, "claude-code", "--json", ...args]);
  expect(result.status, result.stderr).toBe(0);
  return (json(result) as { data: unknown }).data;
}
async function send(input: unknown, dir = cwd, token = USER_TOKEN) {
  const result = await call(
    ["callback", "claude-code", "--pid", String(process.pid)],
    JSON.stringify(input),
    dir,
    token,
  );
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout + result.stderr).not.toContain(fixtures.secret);
  return json(result) as HookOutput;
}
async function fire(surface: Surface) {
  const { input, output } = fixtures.events[surface];
  const result = await send(input);
  if (Object.keys(output).length) expect(result).toMatchObject(output);
  else expect(result).toEqual({});
  return result;
}
function sessions() {
  return [...api.coordination.sessions.values()];
}

it("keeps user settings and hooks across dry runs, reinstalls, disable and removal", async () => {
  const binding = readFileSync(join(cwd, ".hivemind.json"), "utf8");
  expect(await manage("install", "--dry-run")).toMatchObject({ dryRun: true });
  expect(existsSync(join(cwd, ".claude"))).toBe(false);
  mkdirSync(join(cwd, ".claude"));
  const original = {
    permissions: { allow: ["Bash(pnpm test)"] },
    env: { KEEP: "1" },
    hooks: {
      Stop: [{ hooks: [{ type: "command", command: "user-hook" }] }],
      PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "guard" }] }],
    },
  };
  writeFileSync(settings, JSON.stringify(original));
  const local = join(cwd, ".claude", "settings.local.json");
  writeFileSync(local, '{"model":"haiku"}');
  expect(await manage("install")).toMatchObject({ changes: expect.arrayContaining(["Interrupt"]) });
  const installed = readFileSync(settings, "utf8");
  expect(installed).not.toContain(home);
  expect(JSON.parse(installed)).toMatchObject({ permissions: original.permissions });
  for (const action of ["install", "upgrade"])
    expect(await manage(action)).toMatchObject({ changes: [] });
  await manage("disable");
  expect(await manage("doctor")).toMatchObject({
    harness: "claude-code",
    configured: true,
    disabled: true,
    host: "allowed",
    version: null,
    receipt: null,
    limitations: [expect.stringContaining("/hooks")],
  });
  await manage("enable");
  expect(readFileSync(settings, "utf8")).toBe(installed);
  const edited = installed.replace('"timeout": 7', '"timeout": 8');
  writeFileSync(settings, edited);
  expect((await call(["uninstall", "claude-code"])).status).toBe(1);
  expect(await manage("doctor")).toMatchObject({ modified: expect.arrayContaining(["Stop"]) });
  writeFileSync(settings, installed);
  await manage("uninstall");
  expect(JSON.parse(readFileSync(settings, "utf8"))).toEqual(original);
  expect(await manage("uninstall")).toMatchObject({ changes: [] });
  expect(readFileSync(local, "utf8")).toBe('{"model":"haiku"}');
  expect(readFileSync(join(cwd, ".hivemind.json"), "utf8")).toBe(binding);
});

it("reports disabled hooks from the settings layer that wins", async () => {
  await manage("install");
  mkdirSync(join(home, ".claude"));
  writeFileSync(join(home, ".claude", "settings.json"), '{"disableAllHooks":true}');
  expect(await manage("doctor")).toMatchObject({ host: "disabled" });
  writeFileSync(join(cwd, ".claude", "settings.local.json"), '{"disableAllHooks":false}');
  expect(await manage("doctor")).toMatchObject({ host: "allowed" });
  writeFileSync(join(cwd, ".claude", "settings.local.json"), "{broken");
  expect(await manage("doctor")).toMatchObject({ host: "unknown" });
});

it("replays one Claude Code run across turns, interrupts, failures, children, compaction and clear", async () => {
  await manage("install");
  const start = await fire("SessionStart.startup");
  const [parent] = sessions();
  if (!parent) throw new Error("Session not recorded");
  expect(parent.agent).toMatch(/^claude-code thread [a-f0-9]{16}$/);
  expect(start.hookSpecificOutput?.additionalContext).toContain(parent.id);
  expect(readFileSync(envFile, "utf8")).toBe(`export HIVEMIND_SESSION=${parent.id}\n`);
  await fire("UserPromptSubmit");
  await fire("PostToolUse");
  await fire("PostToolUseFailure");
  await fire("Stop");
  expect(parent.status).toBe("idle");
  await fire("UserPromptSubmit");
  expect(parent.status).toBe("active");
  await fire("Interrupt");
  expect(parent.status).toBe("idle");
  await fire("UserPromptSubmit");
  await fire("StopFailure");
  expect(parent.status).toBe("idle");
  const started = await fire("SubagentStart");
  const child = sessions()[1];
  expect(child?.agent).toContain("claude-code child");
  expect(started.hookSpecificOutput?.additionalContext).toContain(child?.id);
  await fire("SubagentStart");
  await fire("PostToolUse.child");
  await fire("SubagentStop");
  await fire("SubagentStop");
  expect(child?.status).toBe("ended");
  expect(child?.summary).toContain("1 activity callback");
  expect(parent.status).toBe("idle");
  for (const surface of ["SessionStart.resume", "SubagentStop.compaction", "SessionStart.compact"])
    await fire(surface as Surface);
  expect(sessions()).toHaveLength(2);
  expect(parent.status).toBe("active");
  await fire("SessionEnd.clear");
  await fire("SessionEnd.clear");
  expect(parent.status).toBe("ended");
  expect(parent.summary).toContain("2 activity callbacks");
  const cleared = await fire("SessionStart.clear");
  const next = sessions()[2];
  expect(next && next.id !== parent.id).toBe(true);
  expect(cleared.hookSpecificOutput?.additionalContext).toContain(next?.id);
  await fire("SessionEnd");
  expect(next?.status).toBe("ended");
  expect(await manage("doctor")).toMatchObject({
    receipt: { event: "SessionEnd", lastSuccess: expect.any(String), degraded: null },
  });
  const recorded = api.requests.map((r) => r.url + r.body).join("");
  for (const raw of [fixtures.secret, "fixture-session", "fixture-child", home, USER_TOKEN])
    expect(recorded).not.toContain(raw);
});

it("posts nothing for unbound checkouts, opt-out, unknown events or missing fields", async () => {
  await manage("install");
  const start = fixtures.events["SessionStart.startup"].input;
  expect(await send(start, home)).toEqual({});
  await manage("disable");
  await manage("install");
  expect(await send(start)).toEqual({});
  expect(await manage("doctor")).toMatchObject({ disabled: true, receipt: null });
  await manage("enable");
  const { session_id: _, ...anonymous } = start;
  const { agent_id: __, ...orphan } = fixtures.events.SubagentStart.input;
  for (const input of [
    anonymous,
    orphan,
    { ...start, hook_event_name: "Notification", notification_type: "idle_prompt" },
    fixtures.secret,
  ])
    expect(await send(input)).toEqual({});
  expect(api.requests).toHaveLength(0);
  expect(existsSync(envFile)).toBe(false);
});

it("surfaces lost access and recovers with the same Session", async () => {
  await manage("install");
  const failed = await send(fixtures.events["SessionStart.startup"].input, cwd, "revoked-token");
  expect(failed.systemMessage).toContain("access-denied");
  const planned = readFileSync(envFile, "utf8").match(/^export HIVEMIND_SESSION=(\S+)\n$/)?.[1];
  expect(planned).toBeTruthy();
  await fire("UserPromptSubmit");
  expect(sessions().map((session) => session.id)).toEqual([planned]);
  const lost = await send(fixtures.events.UserPromptSubmit.input, cwd, "revoked-token");
  expect(lost.systemMessage).toContain("access-denied");
  expect(lost.hookSpecificOutput).toBeUndefined();
  expect(await manage("doctor")).toMatchObject({
    receipt: { event: "UserPromptSubmit", degraded: "access-denied" },
  });
  const resumed = await fire("UserPromptSubmit");
  expect(resumed.systemMessage).toBeUndefined();
  expect(sessions()).toHaveLength(1);
  await fire("SessionEnd.clear");
});
