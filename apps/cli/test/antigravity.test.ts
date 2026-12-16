import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { json, runAsync, shippedBinary } from "./helpers/binaries.ts";
import { type FakeBackend, ORG_A, startFakeBackend, USER_TOKEN } from "./helpers/fake-backend.ts";
import { gitFixture } from "./helpers/git-fixture.ts";

let api: FakeBackend;
let cwd: string;
let home: string;
let hooksPath: string;
const secret = "unshared antigravity fixture contents";

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "antigravity-hooks-"));
  api = await startFakeBackend();
  cwd = gitFixture(home).origin(
    { "a.ts": "original" },
    { projectId: api.addProject(ORG_A.id, "antigravity").id },
  ).work;
  hooksPath = join(cwd, ".agents", "hooks.json");
});

afterEach(async () => {
  await api.close();
  rmSync(home, { force: true, recursive: true });
});

function call(
  args: string[],
  input?: string,
  dir = cwd,
  extraEnv: Record<string, string | undefined> = {},
) {
  return runAsync(shippedBinary(), ["harness", ...args, "--server", api.origin], {
    cwd: dir,
    env: {
      HOME: home,
      XDG_CONFIG_HOME: home,
      HIVEMIND_TOKEN: USER_TOKEN,
      HIVEMIND_SESSION: secret,
      ...extraEnv,
    },
    input,
    timeout: 9000,
  });
}

async function manage(
  action: string,
  args: string[] = [],
  extraEnv: Record<string, string | undefined> = {},
) {
  const result = await call([action, "antigravity", "--json", ...args], undefined, cwd, extraEnv);
  expect(result.status, result.stderr).toBe(0);
  return (json(result) as { data: unknown }).data;
}

interface AntigravityHookOutput {
  injectSteps?: { systemMessage?: { systemMessage?: string } }[];
}

async function fire(
  payload: Record<string, unknown>,
  options: { dir?: string; pid?: number; token?: string } = {},
) {
  const dir = options.dir ?? join(cwd, ".agents");
  const pid = options.pid ?? process.pid;
  const result = await call(
    ["callback", "antigravity", "--pid", String(pid)],
    JSON.stringify(payload),
    dir,
    options.token === undefined ? {} : { HIVEMIND_TOKEN: options.token },
  );
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout + result.stderr).not.toContain(secret);
  return json(result) as AntigravityHookOutput;
}

function cliFixture(event: string, extra: Record<string, unknown> = {}) {
  return {
    hookEventName: event,
    conversationId: "cli-conv-fixture",
    rootConversationId: "cli-conv-fixture",
    cwd,
    workspacePaths: [cwd],
    transcriptPath: `${home}/.gemini/antigravity-cli/brain/cli-conv-fixture/transcript.jsonl`,
    artifactDirectoryPath: `${home}/.gemini/antigravity-cli/brain/cli-conv-fixture`,
    modelName: "gemini-4-carbon-low",
    lastUserInput: secret,
    ...extra,
  };
}

function editorFixture(event: string, extra: Record<string, unknown> = {}) {
  return {
    hookEventName: event,
    conversationId: "editor-root-fixture",
    rootConversationId: "editor-root-fixture",
    cwd,
    workspacePaths: [cwd],
    transcriptPath: `${home}/.gemini/antigravity-ide/brain/editor-root-fixture/transcript.jsonl`,
    artifactDirectoryPath: `${home}/.gemini/antigravity-ide/brain/editor-root-fixture`,
    modelName: "gemini-4-neon-high",
    lastUserInput: secret,
    ...extra,
  };
}

async function waitFor(predicate: () => boolean, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  expect(predicate()).toBe(true);
}

it("preserves user hooks and settings across dry runs, reinstall twice, disable, upgrade and uninstall", async () => {
  const binding = readFileSync(join(cwd, ".hivemind.json"), "utf8");
  expect(await manage("install", ["--dry-run"])).toMatchObject({ dryRun: true });
  expect(existsSync(join(cwd, ".agents"))).toBe(false);

  mkdirSync(join(cwd, ".agents", "skills", "custom"), { recursive: true });
  writeFileSync(join(cwd, ".agents", "skills", "custom", "SKILL.md"), "user skill");
  const original = {
    "lint-checker": {
      PostToolUse: [
        {
          matcher: "run_command",
          hooks: [{ type: "command", command: "user-lint", timeout: 10 }],
        },
      ],
    },
    "safety-gate": {
      enabled: false,
      PreToolUse: [{ matcher: "*", hooks: [{ command: "user-safety" }] }],
    },
  };
  writeFileSync(hooksPath, JSON.stringify(original, null, 2));

  await manage("install");
  const installed = readFileSync(hooksPath, "utf8");
  expect(installed).not.toContain(home);
  expect(installed).not.toContain(api.origin);
  expect(installed).not.toContain(USER_TOKEN);

  expect(await manage("install")).toMatchObject({ changes: [] });
  expect(await manage("install")).toMatchObject({ changes: [] });
  expect(await manage("upgrade")).toMatchObject({ changes: [] });
  expect(await manage("doctor")).toMatchObject({
    harness: "antigravity",
    configured: true,
    disabled: false,
    host: "missing",
    receipt: null,
    limitations: expect.arrayContaining([expect.stringContaining("SessionEnd")]),
  });
  expect(readFileSync(hooksPath, "utf8")).toBe(installed);

  const edited = installed.replace('"timeout": 7', '"timeout": 8');
  writeFileSync(hooksPath, edited);
  expect((await call(["uninstall", "antigravity"])).status).toBe(1);
  expect(readFileSync(hooksPath, "utf8")).toBe(edited);
  expect(await manage("doctor")).toMatchObject({
    modified: expect.arrayContaining(["SessionStart"]),
  });

  writeFileSync(hooksPath, installed.replace("user-lint", "edited-by-user"));
  expect(await manage("disable")).toMatchObject({ disabled: true, changed: true });
  expect(await manage("uninstall")).toMatchObject({
    changes: ["SessionStart", "PreInvocation", "PostToolUse", "PostInvocation", "Stop"],
  });
  expect(JSON.parse(readFileSync(hooksPath, "utf8"))).toEqual(
    JSON.parse(JSON.stringify(original).replace("user-lint", "edited-by-user")),
  );
  expect(await manage("uninstall")).toMatchObject({ changes: [] });
  expect(readFileSync(join(cwd, ".agents", "skills", "custom", "SKILL.md"), "utf8")).toBe(
    "user skill",
  );
  expect(readFileSync(join(cwd, ".hivemind.json"), "utf8")).toBe(binding);
});

it("refuses symlinks and malformed hooks files without overwriting them", async () => {
  symlinkSync(home, join(cwd, ".agents"));
  expect((await call(["install", "antigravity"])).status).toBe(1);
  expect(existsSync(join(home, "hooks.json"))).toBe(false);
  rmSync(join(cwd, ".agents"));

  mkdirSync(join(cwd, ".agents"));
  writeFileSync(hooksPath, "{broken");
  expect((await call(["install", "antigravity"])).status).toBe(1);
  expect(readFileSync(hooksPath, "utf8")).toBe("{broken");
});

it("handles CLI and editor fixtures across repeated invocations, duplicates, missing fields, cancellation, child activity and lost access", async () => {
  await manage("install");

  const start = await fire(cliFixture("SessionStart"));
  const [parent] = api.coordination.sessions.values();
  if (!parent) throw new Error("Session not recorded");
  expect(start.injectSteps?.[0]?.systemMessage?.systemMessage).toContain(parent.id);
  expect("hookSpecificOutput" in start).toBe(false);

  expect(await fire(cliFixture("SessionStart"))).toEqual({});
  expect(await fire(cliFixture("PreInvocation", { invocationNum: 0, initialNumSteps: 1 }))).toEqual(
    {},
  );

  const longToolId = `toolu_${"x".repeat(506)}`;
  expect(
    await fire(
      cliFixture("PostToolUse", {
        stepIdx: 3,
        toolCall: { id: longToolId, name: "read_file", args: { Path: secret } },
        result: secret.repeat(200),
        error: "",
      }),
    ),
  ).toEqual({});
  expect(
    await fire(
      cliFixture("PostToolUse", {
        stepIdx: 3,
        toolCall: { id: longToolId, name: "read_file", args: { Path: secret } },
        result: secret,
        error: "",
      }),
    ),
  ).toEqual({});
  const runFiles = readdirSync(join(home, "hivemind", "runs"))
    .map((name) => readFileSync(join(home, "hivemind", "runs", name), "utf8"))
    .join("");
  expect(runFiles).not.toContain(longToolId);
  expect(
    await fire(cliFixture("PostInvocation", { invocationNum: 0, initialNumSteps: 1 })),
  ).toEqual({});
  expect(await fire(cliFixture("PreInvocation", { invocationNum: 1, initialNumSteps: 4 }))).toEqual(
    {},
  );
  expect(
    await fire(cliFixture("PostInvocation", { invocationNum: 1, initialNumSteps: 4 })),
  ).toEqual({});
  expect(
    await fire(
      cliFixture("Stop", {
        executionNum: 0,
        terminationReason: "NO_TOOL_CALL",
        error: "",
        fullyIdle: true,
        continuationActive: false,
      }),
    ),
  ).toEqual({});
  expect(parent.status).toBe("idle");

  const turn2 = await fire(cliFixture("PreInvocation", { invocationNum: 0, initialNumSteps: 6 }));
  expect(turn2.injectSteps?.[0]?.systemMessage?.systemMessage).toContain(parent.id);
  expect(parent.status).toBe("active");

  expect(
    await fire(
      cliFixture("Stop", {
        executionNum: 0,
        terminationReason: "USER_CANCELED",
        fullyIdle: true,
        continuationActive: false,
      }),
    ),
  ).toEqual({});
  expect(parent.status).toBe("idle");

  const afterCancel = await fire(
    cliFixture("PreInvocation", { invocationNum: 0, initialNumSteps: 8 }),
  );
  expect(afterCancel.injectSteps?.[0]?.systemMessage?.systemMessage).toContain(parent.id);
  expect(parent.status).toBe("active");

  const editorStart = await fire(editorFixture("SessionStart"));
  const editorParent = [...api.coordination.sessions.values()][1];
  if (!editorParent) throw new Error("Editor Session not recorded");
  expect(editorStart.injectSteps?.[0]?.systemMessage?.systemMessage).toContain(editorParent.id);

  await fire(
    editorFixture("Stop", {
      executionNum: 0,
      terminationReason: "NO_TOOL_CALL",
      fullyIdle: false,
      continuationActive: false,
    }),
  );
  expect(editorParent.status).toBe("active");

  await fire(
    editorFixture("Stop", {
      executionNum: 1,
      terminationReason: "USER_CANCELED",
      fullyIdle: false,
      continuationActive: false,
    }),
  );
  expect(editorParent.status).toBe("active");

  const childStart = await fire(
    editorFixture("SessionStart", {
      conversationId: "editor-child-fixture",
      rootConversationId: "editor-root-fixture",
    }),
  );
  const childSession = [...api.coordination.sessions.values()][2];
  if (!childSession) throw new Error("Child Session not recorded");
  expect(childSession.agent).toContain("antigravity child thread");
  expect(childStart.injectSteps?.[0]?.systemMessage?.systemMessage).toContain(childSession.id);

  await fire(
    editorFixture("PostToolUse", {
      conversationId: "editor-child-fixture",
      rootConversationId: "editor-root-fixture",
      stepIdx: 4,
      toolCall: { id: "toolu_child_1", name: "read_file", args: { Path: secret } },
    }),
  );
  await fire(
    editorFixture("Stop", {
      conversationId: "editor-child-fixture",
      rootConversationId: "editor-root-fixture",
      executionNum: 0,
      terminationReason: "NO_TOOL_CALL",
      fullyIdle: true,
    }),
  );
  expect(childSession.status).toBe("idle");
  expect(editorParent.status).toBe("active");

  const legacyStart = await fire({
    hookEventName: "PreInvocation",
    conversationId: "legacy-missing-fields",
    rootConversationId: "",
  });
  const legacySession = [...api.coordination.sessions.values()][3];
  if (!legacySession) throw new Error("Legacy Session not recorded");
  expect(legacyStart.injectSteps?.[0]?.systemMessage?.systemMessage).toContain(legacySession.id);
  expect(
    await fire({
      hookEventName: "PostToolUse",
      conversationId: "legacy-missing-fields",
      toolCall: null,
    }),
  ).toEqual({});
  expect(
    await fire({
      hookEventName: "Stop",
      conversationId: "legacy-missing-fields",
    }),
  ).toEqual({});
  expect(legacySession.status).toBe("idle");

  expect(await fire({ hookEventName: "SessionStart" })).toEqual({});
  expect(await fire({ hookEventName: "UnknownEvent", conversationId: "bad" })).toEqual({});

  api.users.delete(USER_TOKEN);
  expect(await fire(cliFixture("PreInvocation", { invocationNum: 0, initialNumSteps: 9 }))).toEqual(
    {},
  );
  const doctor = await manage("doctor");
  expect(doctor).toMatchObject({
    receipt: {
      event: "PreInvocation",
      lastSuccess: expect.any(String),
      degraded: "access-denied",
    },
  });

  const recorded = api.requests.map((r) => r.url + r.body).join("") + JSON.stringify(doctor);
  for (const raw of [
    secret,
    "cli-conv-fixture",
    "editor-root-fixture",
    "editor-child-fixture",
    "legacy-missing-fields",
    home,
    USER_TOKEN,
  ]) {
    expect(recorded).not.toContain(raw);
  }
});

it("finalizes automatically when a stopped host exits and leaves a crashed host to expire", async () => {
  await manage("install");

  const cleanHolder = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
    stdio: "ignore",
  });
  const crashHolder = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
    stdio: "ignore",
  });
  try {
    await fire(
      cliFixture("SessionStart", {
        conversationId: "clean-exit-conv",
        rootConversationId: "clean-exit-conv",
      }),
      {
        pid: cleanHolder.pid,
      },
    );
    await fire(
      cliFixture("PostToolUse", {
        conversationId: "clean-exit-conv",
        rootConversationId: "clean-exit-conv",
        stepIdx: 2,
        toolCall: { id: "toolu_clean" },
      }),
      { pid: cleanHolder.pid },
    );
    await fire(
      cliFixture("Stop", {
        conversationId: "clean-exit-conv",
        rootConversationId: "clean-exit-conv",
        executionNum: 0,
        terminationReason: "NO_TOOL_CALL",
        fullyIdle: true,
      }),
      { pid: cleanHolder.pid },
    );

    const cleanSession = [...api.coordination.sessions.values()][0];
    if (!cleanSession) throw new Error("Clean Session not recorded");
    expect(cleanSession.status).toBe("idle");

    cleanHolder.kill("SIGTERM");
    await once(cleanHolder, "exit");
    await waitFor(() => cleanSession.status === "ended", 6000);
    expect(cleanSession.summary).toContain("1 activity callback");

    await fire(
      cliFixture("SessionStart", {
        conversationId: "crash-exit-conv",
        rootConversationId: "crash-exit-conv",
      }),
      { pid: crashHolder.pid },
    );
    const crashSession = [...api.coordination.sessions.values()][1];
    if (!crashSession) throw new Error("Crash Session not recorded");
    expect(crashSession.status).toBe("active");

    crashHolder.kill("SIGKILL");
    await once(crashHolder, "exit");
    await new Promise((resolve) => setTimeout(resolve, 2000));
    expect(crashSession.status).toBe("active");
    expect(crashSession.summary).toBeNull();
  } finally {
    cleanHolder.kill("SIGKILL");
    crashHolder.kill("SIGKILL");
  }
});

it("emits nothing from unbound repositories or when Project reporting is disabled", async () => {
  await manage("install");
  const unbound = mkdtempSync(join(home, "unbound-"));
  mkdirSync(join(unbound, ".git"));
  expect(await fire(cliFixture("SessionStart"), { dir: unbound })).toEqual({});
  expect(api.requests).toHaveLength(0);

  await manage("disable");
  await manage("upgrade");
  expect(await fire(cliFixture("SessionStart"))).toEqual({});
  expect(api.requests).toHaveLength(0);
  expect(await manage("doctor")).toMatchObject({ disabled: true, receipt: null });

  await manage("enable");
  await fire(cliFixture("SessionStart"));
  expect(api.coordination.sessions.size).toBe(1);
});

it("reports host availability, disabled hooks, duplicates and limitations in doctor", async () => {
  await manage("install");

  const binDir = join(home, "bin");
  mkdirSync(binDir);
  writeFileSync(join(binDir, "agy"), "#!/bin/sh\necho 1.5.31\n", { mode: 0o755 });
  expect(await manage("doctor", [], { PATH: `${binDir}:/usr/bin:/bin` })).toMatchObject({
    configured: true,
    host: "detected",
    version: "1.5.31",
    receipt: null,
  });

  mkdirSync(join(home, ".gemini", "config"), { recursive: true });
  writeFileSync(
    join(home, ".gemini", "config", "hooks.json"),
    JSON.stringify({
      hivemind: {
        enabled: false,
        SessionStart: [
          { type: "command", command: 'exec hivemind harness callback antigravity --pid "$PPID"' },
        ],
      },
    }),
  );
  expect(await manage("doctor", [], { PATH: `${binDir}:/usr/bin:/bin` })).toMatchObject({
    configured: true,
    host: "detected",
    version: "1.5.31",
  });

  writeFileSync(join(home, ".gemini", "config", "hooks.json"), "{broken");
  expect(await manage("doctor", [], { PATH: `${binDir}:/usr/bin:/bin` })).toMatchObject({
    configured: true,
    host: "detected",
    version: "1.5.31",
    limitations: expect.arrayContaining([expect.stringContaining("~/.gemini/config/hooks.json")]),
  });

  writeFileSync(
    join(home, ".gemini", "config", "hooks.json"),
    JSON.stringify({
      hivemind: {
        SessionStart: [
          { type: "command", command: 'exec hivemind harness callback antigravity --pid "$PPID"' },
        ],
      },
    }),
  );
  expect(await manage("doctor", [], { PATH: `${binDir}:/usr/bin:/bin` })).toMatchObject({
    configured: true,
    host: "duplicate",
  });
  rmSync(join(home, ".gemini", "config", "hooks.json"));

  const current = JSON.parse(readFileSync(hooksPath, "utf8")) as Record<
    string,
    Record<string, unknown>
  >;
  current.hivemind = { enabled: false, ...current.hivemind };
  writeFileSync(hooksPath, JSON.stringify(current, null, 2));
  expect(await manage("doctor", [], { PATH: `${binDir}:/usr/bin:/bin` })).toMatchObject({
    configured: true,
    host: "disabled",
    modified: [],
  });
  expect((await call(["install", "antigravity"])).status).toBe(1);
  expect(await manage("uninstall")).toMatchObject({
    changes: ["SessionStart", "PreInvocation", "PostToolUse", "PostInvocation", "Stop"],
  });
  expect(existsSync(hooksPath)).toBe(false);
});

it("starts a replacement Session when work resumes after idle abandonment in a persistent host", async () => {
  await manage("install");

  await fire(editorFixture("SessionStart"));
  await fire(
    editorFixture("Stop", {
      executionNum: 0,
      terminationReason: "NO_TOOL_CALL",
      fullyIdle: true,
    }),
  );
  const [first] = api.coordination.sessions.values();
  if (!first) throw new Error("Initial Session not recorded");
  expect(first.status).toBe("idle");

  first.status = "abandoned";

  const resumedDirectly = await fire(
    editorFixture("PreInvocation", { invocationNum: 0, initialNumSteps: 9 }),
  );
  expect(api.coordination.sessions.size).toBe(2);
  const second = [...api.coordination.sessions.values()][1];
  if (!second) throw new Error("Replacement Session not recorded");
  expect(second.id).not.toBe(first.id);
  expect(second.agent).toBe(first.agent);
  expect(second.status).toBe("active");
  expect(resumedDirectly.injectSteps?.[0]?.systemMessage?.systemMessage).toContain(second.id);

  await fire(
    editorFixture("PostToolUse", {
      stepIdx: 11,
      toolCall: { id: "toolu_after_abandon" },
    }),
  );
  await fire(
    editorFixture("Stop", {
      executionNum: 0,
      terminationReason: "NO_TOOL_CALL",
      fullyIdle: true,
    }),
  );
  expect(second.status).toBe("idle");

  second.status = "abandoned";

  expect(
    await fire(
      editorFixture("Stop", {
        executionNum: 1,
        terminationReason: "NO_TOOL_CALL",
        fullyIdle: true,
      }),
    ),
  ).toEqual({});
  expect(api.coordination.sessions.size).toBe(2);

  const resumedAfterStop = await fire(
    editorFixture("PreInvocation", { invocationNum: 0, initialNumSteps: 14 }),
  );
  expect(api.coordination.sessions.size).toBe(3);
  const third = [...api.coordination.sessions.values()][2];
  if (!third) throw new Error("Third Session not recorded");
  expect(third.id).not.toBe(second.id);
  expect(third.agent).toBe(first.agent);
  expect(third.status).toBe("active");
  expect(resumedAfterStop.injectSteps?.[0]?.systemMessage?.systemMessage).toContain(third.id);
});

it("retries transient Stop sync and exit-finalization failures automatically", async () => {
  await manage("install");

  const holder = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
    stdio: "ignore",
  });
  try {
    await fire(
      cliFixture("SessionStart", {
        conversationId: "retry-sync-conv",
        rootConversationId: "retry-sync-conv",
      }),
      { pid: holder.pid },
    );
    const [session] = api.coordination.sessions.values();
    if (!session) throw new Error("Session not recorded");
    expect(session.status).toBe("active");

    const originalHandle = api.coordination.handle;
    let dropNextHeartbeat = true;
    let dropNextEnd = true;
    api.coordination.handle = async (request, response) => {
      if (dropNextHeartbeat && request.method === "POST" && request.parts.at(-1) === "heartbeat") {
        dropNextHeartbeat = false;
        response.destroy();
        return;
      }
      if (dropNextEnd && request.method === "POST" && request.parts.at(-1) === "end") {
        dropNextEnd = false;
        response.destroy();
        return;
      }
      await originalHandle(request, response);
    };

    await fire(
      cliFixture("Stop", {
        conversationId: "retry-sync-conv",
        rootConversationId: "retry-sync-conv",
        executionNum: 0,
        terminationReason: "NO_TOOL_CALL",
        fullyIdle: true,
      }),
      { pid: holder.pid },
    );
    expect(session.status).toBe("active");

    const runsDir = join(home, "hivemind", "runs");
    const runFile = join(
      runsDir,
      readdirSync(runsDir).find(
        (name) =>
          name.endsWith(".json") &&
          JSON.parse(readFileSync(join(runsDir, name), "utf8")).sessionId === session.id,
      ) as string,
    );
    const persisted = JSON.parse(readFileSync(runFile, "utf8")) as { nextAt: number };
    writeFileSync(`${runFile}.tmp`, JSON.stringify({ ...persisted, nextAt: Date.now() - 1000 }), {
      mode: 0o600,
    });
    renameSync(`${runFile}.tmp`, runFile);

    await waitFor(() => session.status === "idle", 6000);

    holder.kill("SIGTERM");
    await once(holder, "exit");
    await waitFor(() => session.status === "ended", 8000);
    expect(session.summary).toContain("Observed 0 activity callbacks");
  } finally {
    holder.kill("SIGKILL");
  }
});
