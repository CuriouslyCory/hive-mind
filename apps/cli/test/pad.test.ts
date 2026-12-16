import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { anyCliEnvelopeSchema, exitCodeForEnvelope } from "@hivemind/contract";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { createCredentialManager } from "../src/credentials/manager.ts";
import { commandHarness } from "./helpers/commands.ts";
import {
  type FakeBackend,
  type FakeProject,
  ORG_A,
  startFakeBackend,
  USER_TOKEN,
} from "./helpers/fake-backend.ts";
import { expectGolden } from "./helpers/golden.ts";

const harness = commandHarness();
const scratch = realpathSync(mkdtempSync(join(tmpdir(), "hivemind-pad-")));
afterAll(() => {
  harness.cleanup();
  rmSync(scratch, { recursive: true, force: true });
});

let api: FakeBackend;
let project: FakeProject;
let work: string;
let counter = 0;

beforeEach(async () => {
  api = await startFakeBackend();
  await createCredentialManager({ env: {}, interactive: false, file: harness.file }).save(
    api.origin,
    USER_TOKEN,
  );
  project = api.addProject(ORG_A.id, "pads");
  work = join(scratch, `work-${counter++}`);
  mkdirSync(work, { recursive: true });
  writeFileSync(
    join(work, ".hivemind.json"),
    JSON.stringify({ version: 1, projectId: project.id }),
  );
});
afterEach(async () => {
  await api.close();
});

type RunOptions = Parameters<typeof harness.run>[1];

function run(argv: string[], options: RunOptions = {}) {
  return harness.run([...argv, "--server", api.origin], {
    cwd: work,
    env: { PATH: process.env.PATH, HOME: scratch },
    ...options,
  });
}

async function json(argv: string[], options: RunOptions = {}) {
  const result = await run([...argv, "--json"], options);
  const lines = result.stdout.split("\n");
  expect(lines, result.stdout + result.stderr).toHaveLength(2);
  const envelope = anyCliEnvelopeSchema.parse(JSON.parse(lines[0] as string));
  expect(result.code).toBe(exitCodeForEnvelope(envelope));
  const data = envelope.ok ? envelope.data : undefined;
  const error = envelope.ok ? undefined : envelope.error;
  return { ...result, envelope, data, error };
}

function at<T = string>(value: unknown, path: string): T {
  let current = value;
  for (const key of path.split(".")) current = (current as Record<string, unknown>)[key];
  return current as T;
}

const keysOf = (value: unknown, path: string, field: string) =>
  at<Array<Record<string, unknown>>>(value, path).map((item) => item[field]);

const padRequests = () =>
  api.requests.filter((request) => /\/projects\/[^/]+\/(?:scratchpads|briefing)/.test(request.url));

describe("pad", () => {
  it("create matches the golden envelope; human mode prints only the key", async () => {
    await json(["plan", "create", "--title", "Release", "--status", "active"]);
    const created = await json([
      "pad",
      "create",
      "release",
      "--title",
      "Release checklist",
      "--purpose",
      "What has to be true before we cut 0.2.0.",
      "--body",
      "Changeset pending.",
      "--links",
      "plan:PLAN-1",
      "--pin",
    ]);
    expectGolden(created.envelope, "cli.pad-create.json");
    expect(created.data).toMatchObject({
      created: true,
      scratchpad: { key: "release", revision: 1, pinnedPosition: 1 },
    });
    const human = await run(["pad", "create", "spike", "--title", "Spike"]);
    expect(human.code).toBe(0);
    expect(human.stdout).toBe("spike\n");
    expect(human.stderr).toContain("Created scratchpad spike");
  });

  it("generates the id once and replays with --id; other input with that id is exit 2", async () => {
    const first = await json(["pad", "create", "once", "--title", "Once"]);
    const id = at(first.data, "scratchpad.id");
    expect(JSON.parse(padRequests().at(-1)?.body ?? "{}").scratchpadId).toBe(id);
    const replay = await json(["pad", "create", "once", "--title", "Once", "--id", id]);
    expect(replay.data).toMatchObject({ created: false, scratchpad: { id } });
    const other = await json(["pad", "create", "once", "--title", "Other", "--id", id]);
    expect(other.code).toBe(2);
    expect(other.error?.code).toBe("CONFLICT");
  });

  it("rejects bad keys, links, revisions and flag mixes before sending", async () => {
    const before = padRequests().length;
    for (const argv of [
      ["pad", "create", "Release", "--title", "x"],
      ["pad", "create", "project-plan", "--title", "x"],
      ["pad", "create", "ok", "--title", "x", "--links", "javascript:alert(1)"],
      ["pad", "create", "ok", "--title", "x", "--links", "https://user:pw@example.com/"],
      ["pad", "create", "ok", "--title", "x", "--links", "task:nope"],
      ["pad", "create", "ok"],
      ["pad", "edit", "ok", "--body", "x"],
      ["pad", "edit", "ok", "--expected-revision", "-1", "--body", "x"],
      ["pad", "edit", "ok", "--expected-revision", "1"],
      ["pad", "edit", "ok", "--expected-revision", "1", "--body", "x", "--clear-body"],
      ["pad", "edit", "ok", "--expected-revision", "1", "--links", "plan:PLAN-1", "--clear-links"],
      ["pad", "archive", "ok"],
      ["pad", "pin", "ok", "--position", "11"],
      ["pad", "note", "ok", "--id", "6f1d2c3b-4a59-4e8f-9a0b-1c2d3e4f5a6b"],
      ["pad", "note", "ok", "--message", "x", "--limit", "5"],
      ["pad", "show", "Not A Key"],
    ]) {
      const result = await json(argv);
      expect([argv.join(" "), result.code]).toEqual([argv.join(" "), 1]);
      expect(result.error?.code).toBe("USAGE_ERROR");
    }
    expect(padRequests()).toHaveLength(before);
  });

  it("edits with an expected revision and turns a stale one into exit 2 with the reread path", async () => {
    await json(["plan", "create", "--title", "Release"]);
    await json(["pad", "create", "release", "--title", "Release"]);
    const edited = await json([
      "pad",
      "edit",
      "release",
      "--expected-revision",
      "1",
      "--title",
      "Release checklist",
      "--links",
      "plan:PLAN-1",
    ]);
    expectGolden(edited.envelope, "cli.pad-edit.json");
    expect(edited.data).toMatchObject({ changed: true, scratchpad: { revision: 2 } });
    const stale = await json(["pad", "edit", "release", "--expected-revision", "1", "--body", "x"]);
    expectGolden(stale.envelope, "cli.error.pad-stale-revision.json");
    expect(stale.code).toBe(2);
    expect(stale.error?.message).toContain("hivemind pad show release");
    const human = await run([
      "pad",
      "edit",
      "release",
      "--expected-revision",
      "2",
      "--clear-links",
    ]);
    expect(human.stdout).toBe("Updated release to revision 3.\n");
  });

  it("shows a pad with its notes, and lists, pages and reads history", async () => {
    await json(["pad", "create", "release", "--title", "Release", "--body", "Line one\nLine two"]);
    for (const text of ["First", "Second", "Third"]) {
      await json(["pad", "note", "release", "--message", text]);
    }
    const shown = await json(["pad", "show", "release", "--limit", "2"]);
    expectGolden(shown.envelope, "cli.pad-show.json");
    expect(keysOf(shown.data, "notes.items", "text")).toEqual(["Third", "Second"]);
    const cursor = at(shown.data, "notes.nextCursor");
    const next = await json(["pad", "note", "release", "--cursor", cursor]);
    expect(keysOf(next.data, "items", "text")).toEqual(["First"]);
    const human = await run(["pad", "show", "release", "--limit", "2"]);
    expect(human.stdout).toContain("Line two\n");
    expect(human.stdout).toContain(`More: --cursor ${cursor}`);

    const list = await json(["pad", "list"]);
    expect(keysOf(list.data, "items", "key")).toEqual([
      "active-threads",
      "project-plan",
      "issues-backlog",
      "release",
    ]);
    const history = await json(["pad", "history", "release"]);
    expect(keysOf(history.data, "items", "change")).toEqual(["created"]);
  });

  it("appends a note once per id and names the id when the answer is lost", async () => {
    await json(["pad", "create", "log", "--title", "Log"]);
    const started = await json(["session", "start", "--agent", "claude-code", "--intent", "Log"]);
    const links = `session:${at(started.data, "session.id")}`;
    const note = await json([
      "pad",
      "note",
      "log",
      "--message",
      "Fixtures pinned.",
      "--links",
      links,
    ]);
    expectGolden(note.envelope, "cli.pad-note.json");
    const id = at(note.data, "note.id");
    const replay = await json([
      "pad",
      "note",
      "log",
      "--message",
      "Fixtures pinned.",
      "--links",
      links,
      "--id",
      id,
    ]);
    expect(replay.data).toMatchObject({ created: false, note: { id } });
    expect(api.coordination.scratchpads.notes).toHaveLength(1);
  });

  it("pins, moves, unpins and archives, keeping archived pads readable", async () => {
    for (const key of ["a", "b"]) await json(["pad", "create", key, "--title", key, "--pin"]);
    const moved = await json(["pad", "pin", "b", "--position", "1"]);
    expect(moved.data).toMatchObject({ changed: true, scratchpad: { pinnedPosition: 1 } });
    expect((await run(["pad", "unpin", "a"])).stdout).toBe("Unpinned a.\n");
    const archived = await json(["pad", "archive", "b", "--expected-revision", "1"]);
    expect(archived.data).toMatchObject({ changed: true, scratchpad: { revision: 2 } });
    const late = await json(["pad", "note", "b", "--message", "late"]);
    expect(late.code).toBe(2);
    expect((await json(["pad", "show", "b"])).code).toBe(0);
    const listed = await json(["pad", "list", "--archived"]);
    expect(keysOf(listed.data, "items", "key")).toEqual(["b"]);
  });

  it("refuses to pin or archive a built-in with exit 1", async () => {
    expect((await json(["pad", "pin", "active-threads"])).code).toBe(1);
    expect((await json(["pad", "archive", "project-plan", "--expected-revision", "0"])).code).toBe(
      1,
    );
  });
});

describe("briefing", () => {
  it("matches the golden envelope and shows the plan, live work and pinned pads", async () => {
    const plan = await json(["plan", "create", "--title", "Scratchpads", "--status", "active"]);
    const planKey = at(plan.data, "plan.key");
    await json(["plan", "decide", planKey, "Group active threads by Session."]);
    await json(["session", "start", "--agent", "claude-code", "--intent", "Write the CLI"]);
    await json([
      "pad",
      "edit",
      "project-plan",
      "--expected-revision",
      "0",
      "--body",
      "## Goals\n\nShip #57.",
    ]);
    await json([
      "pad",
      "create",
      "release",
      "--title",
      "Release",
      "--pin",
      "--links",
      `plan:${planKey}`,
    ]);
    const briefed = await json(["briefing"]);
    expectGolden(briefed.envelope, "cli.briefing.json");
    expect(keysOf(briefed.data, "pinned.items", "links")).toEqual([
      [{ kind: "plan", planId: at(plan.data, "plan.id"), planKey }],
    ]);
    const human = await run(["briefing"]);
    expect(human.code).toBe(0);
    for (const text of [
      "== Project plan (revision 1) ==",
      "Ship #57.",
      `${planKey}  active`,
      "Group active threads by Session.",
      "== Active threads ==",
      "Write the CLI",
      "== Pinned ==",
      "release  Release",
      `Links: ${planKey}`,
    ]) {
      expect(human.stdout).toContain(text);
    }
  });

  it("escapes control characters from scratchpad content in human output", async () => {
    const created = await json(["pad", "create", "hostile", "--title", "Hostile", "--pin"]);
    const row = api.coordination.scratchpads.pads.get(at(created.data, "scratchpad.id"));
    if (!row) throw new Error("setup");
    row.body = "a\u001b[31mred\u0007";
    row.title = "Title\u001b]0;owned\u0007";
    const human = await run(["briefing"]);
    expect(human.stdout).not.toContain("\u001b");
  });
});
