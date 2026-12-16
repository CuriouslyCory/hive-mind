import { countTokens } from "gpt-tokenizer/encoding/o200k_base";
import { afterEach, beforeEach, expect, it } from "vitest";
import { commandHarness } from "./helpers/commands.ts";
import { type FakeBackend, ORG_A, startFakeBackend, USER_TOKEN } from "./helpers/fake-backend.ts";

let api: FakeBackend;
let projectId: string;
let harness: ReturnType<typeof commandHarness>;
beforeEach(async () => {
  api = await startFakeBackend({ usage: true });
  projectId = api.addProject(ORG_A.id, "usage").id;
  harness = commandHarness();
});
afterEach(async () => {
  await api.close();
  harness.cleanup();
});
function run(args: string[], env: Record<string, string> = {}) {
  return harness.run([...args, "--server", api.origin, "--project", projectId], {
    env: { HIVEMIND_TOKEN: USER_TOKEN, ...env },
  });
}
function samples() {
  return api.requests
    .filter((r) => r.url.endsWith("/usage") && r.method === "POST")
    .map((r) => JSON.parse(r.body));
}

it("counts the actual rendered output and submitted text even when measurement storage fails", async () => {
  const intent = "日本語 <|endoftext|> 🚀";
  const start = await run(["session", "start", "--agent", "test", "--intent", intent]);
  expect(start.code, start.stderr).toBe(0);
  const sessionId = start.stdout.trim();
  const status = await run(["status", "--brief", "--session", sessionId]);
  const json = await run(["status", "--json", "--session", sessionId]);
  expect(status.code).toBe(0);
  expect(json.code).toBe(0);
  const records = samples();
  expect(records).toMatchObject([
    {
      source: "session start",
      sessionId,
      reportTokens: countTokens(intent, { disallowedSpecial: new Set() }),
      contextTokens: countTokens(start.stdout),
    },
    {
      source: "status brief",
      sessionId,
      reportTokens: 0,
      contextTokens: countTokens(status.stdout, { disallowedSpecial: new Set() }),
    },
    {
      source: "status",
      sessionId,
      reportTokens: 0,
      contextTokens: countTokens(json.stdout, { disallowedSpecial: new Set() }),
    },
  ]);
  expect(JSON.stringify(records)).not.toContain("日本語");
  expect(new Set(records.map((row) => row.measurementId)).size).toBe(3);
  const disabled = await run(["status", "--brief", "--session", sessionId], {
    HIVEMIND_USAGE: "0",
  });
  expect(disabled.stdout).toBe(status.stdout);
  expect(samples()).toHaveLength(3);
});

it("rejects ambiguous prices, invalid intervals and unknown outcome categories before making a request", async () => {
  for (const args of [
    ["usage", "--since", "yesterday"],
    ["usage", "--since", "2026-01-02T00:00:00Z", "--until", "2026-01-01T00:00:00Z"],
    ["usage", "--output-rate", "2"],
    ["usage", "--input-rate", "-1", "--output-rate", "5"],
    ["checkpoint", "--session", crypto.randomUUID(), "--outcome", "done", "--avoided", "unknown"],
  ])
    expect((await run(args)).code).toBe(1);
  expect(api.requests).toHaveLength(0);
});

it("keeps briefings available with missing or malformed attribution and honors an explicit Session", async () => {
  const id = crypto.randomUUID();
  const env = { HIVEMIND_SESSION: "invalid" };
  for (const result of [
    await run(["briefing"]),
    await run(["briefing"], env),
    await run(["briefing", "--session", id], env),
  ]) {
    expect(result.code, result.stderr).toBe(0);
  }
  expect(samples().map((row) => row.sessionId)).toEqual([undefined, undefined, id]);
});

it("distinguishes an empty Project report from a priced estimate and never records the report", async () => {
  const requests: URL[] = [];
  const result = await harness.run(
    [
      "usage",
      "--json",
      "--server",
      api.origin,
      "--project",
      projectId,
      "--since",
      "2026-01-01T00:00:00Z",
    ],
    {
      env: { HIVEMIND_TOKEN: USER_TOKEN, HIVEMIND_SESSION: crypto.randomUUID() },
      fetch: async (input) => {
        requests.push(new URL(input instanceof Request ? input.url : input));
        return Response.json({ projectId, rows: [] }, { headers: { "x-hivemind-usage": "1" } });
      },
    },
  );
  expect(result.code, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout).data).toMatchObject({
    sessionId: null,
    estimatedCostUsd: null,
    estimatedTokens: 0,
    totals: { measurements: 0 },
  });
  expect(requests).toHaveLength(1);
  expect(requests[0]?.searchParams.get("sessionId")).toBeNull();
  expect(requests[0]?.searchParams.get("since")).toBe("2026-01-01T00:00:00Z");
});
