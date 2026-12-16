import { randomUUID } from "node:crypto";
import { availableBacklogSchema, backlogHistorySchema } from "@hivemind/contract";
import { describeDb } from "@hivemind/db/testing";
import { afterAll, beforeAll, expect, it } from "vitest";
import { type ApiHarness, createApiHarness, type SignedInUser } from "./support/api";

describeDb("Project backlog", () => {
  let api: ApiHarness;
  let owner: SignedInUser;
  beforeAll(async () => {
    api = await createApiHarness();
    owner = await api.signUp();
  });
  afterAll(async () => {
    await api?.drop();
  });
  async function project() {
    const id = await api.createProject(owner);
    const base = `/projects/${id}`;
    const call = (path: string, body?: unknown, token = owner.token) =>
      api.request(base + path, { body, token });
    const apply = (expectedRevision: number, change: unknown, token?: string) =>
      call("/backlog", { change, expectedRevision }, token);
    async function show() {
      const { view } = await (await call("/scratchpads/issues-backlog")).json();
      return availableBacklogSchema.parse(view);
    }
    expect((await apply(0, { op: "phase", key: "now", title: "Now" })).status).toBe(200);
    return { id, call, show, apply };
  }
  const step = { key: "verify", brief: "Check the rollout", finish: "Attach results" };
  const issue = {
    op: "importIssue",
    phase: "now",
    title: "Release",
    key: "release",
    rationale: "Critical",
    steps: [step],
  };
  const url = "https://example.com/result";

  it("serializes edits and rolls back invalid graphs, generated Plans, Tasks and Events together", async () => {
    const { call, apply, show, id } = await project();
    const source = {
      repository: "Example/App",
      number: 1,
      state: "open",
      checkedAt: "2026-01-01T00:00:00Z",
    };
    const race = await Promise.all(["a", "b"].map((key) => apply(1, { ...issue, key, source })));
    expect(race.map((result) => result.status).sort()).toEqual([200, 409]);
    const winner = (await show()).phases[0]?.entries[0];
    expect(
      (await apply(2, { ...issue, source: { ...source, repository: "example/app" } })).status,
    ).toBe(409);
    expect((await apply(2, { ...issue, steps: [{ ...step, requires: ["missing"] }] })).status).toBe(
      400,
    );
    expect((await apply(2, { ...issue, steps: [step, step] })).status).toBe(409);
    expect(
      (await apply(2, { ...issue, steps: [{ ...step, requires: [`${winner?.key}/verify`] }] }))
        .status,
    ).toBe(200);
    expect(
      (
        await apply(3, {
          op: "review",
          reviewed: true,
          key: winner?.key,
          step: { ...step, requires: ["release/verify"] },
        })
      ).status,
    ).toBe(400);
    expect((await show()).revision).toBe(3);
    expect((await (await call("/plans")).json()).items).toHaveLength(2);
    const events = await api.testDb.pool.query(
      "select type from event where project_id=$1 order by seq",
      [id],
    );
    expect(events.rows.map((row) => row.type)).toEqual([
      "backlog.changed",
      "plan.created",
      "task.added",
      "backlog.changed",
      "plan.created",
      "task.added",
      "backlog.changed",
    ]);
  });
  it("keeps links local, preserves a Plan and refuses to remap claimed work", async () => {
    const a = await project();
    const b = await project();
    const planId = randomUUID();
    const taskId = randomUUID();
    const sessionId = randomUUID();
    await a.call("/plans", { planId, status: "active", title: "Keep me", body: "Existing body" });
    await a.call("/plans/PLAN-1/tasks", { taskId, title: "Original" });
    await a.call("/sessions", { sessionId, agent: "codex", intent: "Review" });
    const link = { ...issue, planRef: planId, steps: [{ ...step, taskId }] };
    expect((await b.apply(1, link)).status).toBe(404);
    expect((await b.apply(1, { ...link, planRef: undefined })).status).toBe(404);
    const key = (await api.createKey(owner, b.id)).secret;
    expect((await a.apply(1, link, key)).status).toBe(404);
    expect((await a.call("/backlog/history", undefined, key)).status).toBe(404);
    expect((await a.call(`/tasks/${taskId}/claim`, { sessionId })).status).toBe(200);
    expect((await a.apply(1, link)).status).toBe(409);
    await a.call(`/tasks/${taskId}/release`, { sessionId });
    expect((await a.apply(1, link)).status).toBe(200);
    expect((await a.apply(2, { ...link, key: "duplicate" })).status).toBe(409);
    expect(
      (await a.apply(2, { op: "append", key: "release", step: { ...step, key: "other", taskId } }))
        .status,
    ).toBe(409);
    expect((await a.call(`/tasks/${taskId}/claim`, { sessionId })).status).toBe(200);
    const review = {
      op: "review",
      key: "release",
      reviewed: true,
      step: { ...step, scopes: ["docs/**"] },
    };
    expect((await a.apply(2, review)).status).toBe(409);
    expect((await a.apply(2, { ...review, step: { ...step, taskId: randomUUID() } })).status).toBe(
      400,
    );
    const before = (await a.show()).phases[0]?.entries[0]?.steps[0];
    expect(before).toMatchObject({ taskId, status: "todo", claim: { sessionId } });
    expect(
      (
        await a.apply(2, {
          op: "refresh",
          key: "release",
          title: "New title",
          source: {
            repository: "example/app",
            number: 2,
            state: "closed",
            checkedAt: "2026-01-01T00:00:00Z",
          },
        })
      ).status,
    ).toBe(200);
    expect((await a.show()).phases[0]?.entries[0]?.steps[0]).toEqual(before);
    expect(await (await a.call("/plans/PLAN-1")).json()).toMatchObject({
      title: "Keep me",
      body: "Existing body",
    });
    await api.testDb.pool.query(
      "update agent_session set last_heartbeat_at=clock_timestamp()-interval '6 minutes' where id=$1",
      [sessionId],
    );
    const stale = await a.show();
    const recovery = stale.phases[0]?.entries[0]?.steps[0]?.recovery;
    expect(recovery?.sessionId).toBe(sessionId);
    expect(Date.parse(recovery?.at ?? "")).toBeLessThan(Date.parse(stale.asOf));
    await api.testDb.pool.query(
      "update agent_session set last_heartbeat_at=clock_timestamp() where id=$1",
      [sessionId],
    );
    await api.testDb.pool.query(
      "update task set lease_expires_at=clock_timestamp()-interval '1 minute' where id=$1",
      [taskId],
    );
    expect((await a.show()).phases[0]?.entries[0]?.steps[0]).toMatchObject({
      taskId,
      claim: null,
      ready: true,
      recovery: { sessionId },
    });
  });
  it("keeps dependencies and gates across step reorder and requires explicit review of new scope", async () => {
    const { apply, show } = await project();
    expect((await apply(1, { ...issue, steps: undefined })).status).toBe(200);
    const steps = (await show()).phases[0]?.entries[0]?.steps;
    expect(
      (await apply(2, { op: "resolve", key: "release", stepKey: "implement", url })).status,
    ).toBe(409);
    expect(
      (await apply(2, { op: "moveStep", key: "release", stepKey: "implement", position: 1 }))
        .status,
    ).toBe(200);
    expect((await show()).phases[0]?.entries[0]?.steps).toEqual(steps?.toReversed());
    const review = {
      op: "review",
      key: "release",
      step: { ...step, key: "plan", scopes: ["docs/**"] },
    };
    expect((await apply(3, review)).status).toBe(400);
    expect(
      (await apply(3, { ...review, reviewed: true, step: { ...step, key: "implement" } })).status,
    ).toBe(409);
    expect((await apply(3, { ...review, reviewed: true })).status).toBe(200);
    expect((await show()).phases[0]?.entries[0]?.steps[1]).toMatchObject({
      taskId: steps?.[0]?.taskId,
      scopes: ["docs/**"],
    });
  });
  it("only accepts an attributed User decision, regardless of prose, evidence or Project key access", async () => {
    const { call, apply, show, id } = await project();
    const key = (await api.createKey(owner, id)).secret;
    const gated = { ...step, gate: { kind: "verification", reason: "Check staging" } };
    expect((await apply(1, { ...issue, steps: [gated], title: "Approved" }, key)).status).toBe(200);
    const target = { key: "release", stepKey: "verify", url };
    expect((await apply(2, { op: "evidence", ...target }, key)).status).toBe(200);
    expect((await apply(3, { op: "resolve", ...target }, key)).status).toBe(403);
    expect(
      (await apply(3, { op: "review", key: "release", reviewed: true, step }, key)).status,
    ).toBe(403);
    expect((await show()).phases[0]?.entries[0]?.steps[0]).toMatchObject({
      ready: false,
      waiting: "verification: Check staging",
      resolution: null,
    });
    expect((await apply(3, { op: "resolve", ...target })).status).toBe(200);
    const audit = backlogHistorySchema.parse(
      await (await call("/backlog/history?revision=4")).json(),
    );
    expect(audit.stepKey).toBe("verify");
    expect(audit.actor).toEqual({ kind: "user", userId: owner.id });
    expect(audit.snapshot.phases[0]?.entries[0]?.steps[0]?.resolution).toEqual({
      userId: owner.id,
      revision: 4,
      at: audit.createdAt,
      url,
    });
    expect((await show()).phases[0]?.entries[0]?.steps[0]).toMatchObject({
      ready: true,
      status: "todo",
    });
  });
});
