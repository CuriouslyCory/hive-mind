import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { countTokens } from "gpt-tokenizer/encoding/o200k_base";
import { afterEach, beforeEach, expect, it } from "vitest";
import { json, runAsync, shippedBinary } from "./helpers/binaries.ts";
import { type FakeBackend, ORG_A, startFakeBackend, USER_TOKEN } from "./helpers/fake-backend.ts";
import { gitFixture } from "./helpers/git-fixture.ts";

let api: FakeBackend;
let cwd: string;
let home: string;
let path: string;
const secret = "unshared fixture contents";
beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "codex-hooks-"));
  api = await startFakeBackend({ usage: true });
  cwd = gitFixture(home).origin(
    { "a.ts": "original" },
    { projectId: api.addProject(ORG_A.id, "codex").id },
  ).work;
  path = join(cwd, ".codex", "hooks.json");
});
afterEach(async () => {
  await api.close();
  rmSync(home, { force: true, recursive: true });
});

function call(args: string[], input?: string, dir = cwd) {
  return runAsync(shippedBinary(), ["harness", ...args, "--server", api.origin], {
    cwd: dir,
    env: {
      HOME: home,
      XDG_CONFIG_HOME: home,
      HIVEMIND_TOKEN: USER_TOKEN,
      HIVEMIND_SESSION: secret,
    },
    input,
    timeout: 9000,
  });
}
async function manage(action: string, ...args: string[]) {
  const result = await call([action, "codex", "--json", ...args]);
  expect(result.status, result.stderr).toBe(0);
  return (json(result) as { data: unknown }).data;
}
async function fire(event: string, extra = {}, dir = cwd) {
  const input = {
    hook_event_name: event,
    session_id: "fixture-session",
    transcript_path: secret,
    prompt: secret,
    tool_input: { text: secret },
    ...extra,
  };
  const result = await call(
    ["callback", "codex", "--pid", String(process.pid)],
    JSON.stringify(input),
    dir,
  );
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout + result.stderr).not.toContain(secret);
  return json(result) as {
    hookSpecificOutput?: { hookEventName: string; additionalContext: string };
  };
}

it("keeps other hooks, settings and edits across dry runs, reinstall, upgrade and removal", async () => {
  const binding = readFileSync(join(cwd, ".hivemind.json"), "utf8");
  expect(await manage("install", "--dry-run")).toMatchObject({ dryRun: true });
  expect(existsSync(join(cwd, ".codex"))).toBe(false);
  mkdirSync(join(cwd, ".codex"));
  const original = {
    description: "mine",
    hooks: { Stop: [{ hooks: [{ type: "command", command: "user-hook" }] }] },
  };
  writeFileSync(path, JSON.stringify(original));
  await manage("install");
  const installed = readFileSync(path, "utf8");
  expect(installed).not.toContain(home);
  expect(await manage("install")).toMatchObject({ changes: [] });
  expect(await manage("upgrade")).toMatchObject({ changes: [] });
  expect(await manage("doctor")).toMatchObject({
    configured: true,
    host: "unknown",
    receipt: null,
  });
  expect(readFileSync(path, "utf8")).toBe(installed);
  const edited = installed.replace('"timeout": 7', '"timeout": 8');
  writeFileSync(path, edited);
  expect((await call(["uninstall", "codex"])).status).toBe(1);
  expect(readFileSync(path, "utf8")).toBe(edited);
  writeFileSync(path, installed.replace("user-hook", "edited-by-user"));
  await manage("uninstall");
  expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(
    JSON.parse(JSON.stringify(original).replace("user-hook", "edited-by-user")),
  );
  expect(await manage("uninstall")).toMatchObject({ changes: [] });
  expect(readFileSync(join(cwd, ".hivemind.json"), "utf8")).toBe(binding);
});

it("refuses links and malformed files without overwriting them", async () => {
  symlinkSync(home, join(cwd, ".codex"));
  expect((await call(["install", "codex"])).status).toBe(1);
  expect(existsSync(join(home, "hooks.json"))).toBe(false);
  rmSync(join(cwd, ".codex"));
  mkdirSync(join(cwd, ".codex"));
  writeFileSync(path, "{broken");
  expect((await call(["install", "codex"])).status).toBe(1);
  expect(readFileSync(path, "utf8")).toBe("{broken");
});

it("reports one run across turns, interrupt and compaction, with independent child and true end", async () => {
  await manage("install");
  const start = await fire("SessionStart", { source: "startup" });
  const [parent] = api.coordination.sessions.values();
  if (!parent) throw new Error("Session not recorded");
  expect(start.hookSpecificOutput?.additionalContext).toContain(parent.id);
  await fire("PostToolUse", { tool_response: secret.repeat(2000) });
  await fire("Stop", { last_assistant_message: secret });
  expect(parent.status).toBe("idle");
  await fire("UserPromptSubmit", { turn_id: "another-turn" });
  expect(parent.status).toBe("active");
  await fire("Interrupt");
  expect(parent.status).toBe("idle");
  for (const source of ["resume", "compact"]) {
    expect(
      (await fire("SessionStart", { source })).hookSpecificOutput?.additionalContext,
    ).toContain(parent.id);
  }
  const child = { agent_id: "child-fixture" };
  const started = await fire("SubagentStart", child);
  const secondary = [...api.coordination.sessions.values()][1];
  expect(secondary?.agent).toContain("codex child");
  expect(started.hookSpecificOutput?.additionalContext).toContain(secondary?.id);
  await fire("SubagentStop", child);
  expect(secondary?.status).toBe("ended");
  expect(parent.status).toBe("active");
  await fire("SessionEnd");
  await fire("SessionEnd");
  expect(parent.status).toBe("ended");
  expect(parent.summary).toContain("1 activity callback");
  const usage = api.requests.filter((r) => r.url.endsWith("/usage")).map((r) => JSON.parse(r.body));
  expect(usage.map((item) => item.source)).toEqual([
    "hook start",
    "hook prompt",
    "hook start",
    "hook start",
    "hook child",
  ]);
  expect(usage[0]).toMatchObject({
    sessionId: parent.id,
    contextTokens: countTokens(start.hookSpecificOutput?.additionalContext ?? ""),
    reportTokens: 0,
  });
  expect(usage.at(-1)).toMatchObject({ sessionId: secondary?.id });
  expect(JSON.stringify(usage)).not.toContain("Working in this Project");
  expect(api.coordination.sessions.size).toBe(2);
  const doctor = await manage("doctor");
  expect(doctor).toMatchObject({
    receipt: { event: "SessionEnd", lastSuccess: expect.any(String), degraded: null },
  });
  const recorded = api.requests.map((r) => r.url + r.body).join("") + JSON.stringify(doctor);
  for (const raw of [secret, "fixture-session", "child-fixture", home, USER_TOKEN])
    expect(recorded).not.toContain(raw);
});

it("does not post from unbound directories, on opt-out, or for malformed subagents", async () => {
  await manage("install");
  expect(await fire("SessionStart", {}, home)).toEqual({});
  await manage("disable");
  await manage("upgrade");
  expect(await fire("SessionStart")).toEqual({});
  expect(await manage("doctor")).toMatchObject({ disabled: true, receipt: null });
  await manage("enable");
  expect(await fire("SubagentStart")).toEqual({});
  expect(api.requests).toHaveLength(0);
  await fire("SessionStart");
  expect(api.coordination.sessions.size).toBe(1);
  await fire("SessionEnd");
});

it("checks host trust and enablement independently of callback history", async () => {
  await manage("install");
  const config = JSON.parse(readFileSync(path, "utf8"));
  for (const [trustStatus, enabled, host] of [
    ["untrusted", true, "review-required"],
    ["trusted", false, "disabled"],
    ["trusted", true, "enabled"],
  ] as const) {
    const hooks = Object.keys(config.hooks).map((eventName) => ({
      eventName,
      command: config.hooks[eventName][0].hooks[0].command,
      enabled,
      trustStatus,
    }));
    const reply = JSON.stringify({ id: 2, result: { data: [{ hooks }] } });
    writeFileSync(
      join(home, "codex"),
      `#!/bin/sh
read -r init
echo '{"id":1,"result":{}}'
read -r list
echo '${reply}'
`,
      { mode: 0o755 },
    );
    const result = await runAsync(
      shippedBinary(),
      ["harness", "doctor", "codex", "--server", api.origin, "--json"],
      { cwd, env: { HOME: home, XDG_CONFIG_HOME: home, PATH: `${home}:/usr/bin:/bin` } },
    );
    expect(json(result)).toMatchObject({ data: { configured: true, host, receipt: null } });
  }
});
