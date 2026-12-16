import { randomUUID } from "node:crypto";
import {
  availableBacklogSchema,
  backlogHistorySchema,
  pickupSchema,
  recommendationsSchema,
  touchedPathsContentHash,
} from "@hivemind/contract";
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

  async function setup(steps: unknown[]) {
    const projectData = await project();
    const { call, apply, id } = projectData;
    expect((await apply(1, { ...issue, steps })).status).toBe(200);
    async function start() {
      const sessionId = randomUUID();
      expect(
        (await call("/sessions", { sessionId, agent: "codex", intent: "Release checks" })).status,
      ).toBe(200);
      return sessionId;
    }
    async function events() {
      const result = await api.testDb.pool.query(
        "select type from event where project_id=$1 order by seq",
        [id],
      );
      return result.rows.map((row) => row.type);
    }
    const pickup = (sessionId: string, target?: string, requestId: string = randomUUID()) =>
      call("/backlog/pickup", { sessionId, requestId, target });
    const recommend = async (query = "") =>
      recommendationsSchema.parse(await (await call(`/backlog/recommend${query}`)).json());
    return { ...projectData, start, events, pickup, recommend };
  }

  it("reads without writes, reranking around live and already recommended Scopes", async () => {
    const { call, show, recommend, start, events, pickup } = await setup([
      { ...step, key: "approve", gate: { kind: "decision", reason: "Review release" } },
      { ...step, key: "held", scopes: ["api/**"] },
      { ...step, key: "touch", scopes: ["src/**"] },
      { ...step, key: "overlap", scopes: ["api/users/**"] },
      { ...step, key: "docs", scopes: ["docs/**"] },
      { ...step, key: "readme", scopes: ["docs/readme.md"] },
      { ...step, key: "test", scopes: ["tests/**"] },
      { ...step, key: "after", requires: ["docs"] },
    ]);
    const a = await start();
    expect((await pickup(a, "release/held")).status).toBe(200);
    const paths = ["src/main.ts"];
    const { collectionId } = await (await call(`/sessions/${a}/heartbeat`, {})).json();
    const base = `/sessions/${a}/collections/${collectionId}`;
    await call(`${base}/manifest`, {
      batchCount: 1,
      pathCount: 1,
      omittedPathCount: 0,
      contentHash: await touchedPathsContentHash(paths),
    });
    await call(`${base}/batches`, { batchIndex: 0, paths });
    expect((await recommend()).recommendations[0]?.scope.gaps[0]).toContain(a);
    expect((await call(`${base}/finalize`, {})).status).toBe(200);
    const before = await events();
    const result = await recommend();
    expect(result.recommendations.map((item) => item.ref)).toEqual([
      "release/docs",
      "release/test",
      "release/touch",
    ]);
    expect(result.recommendations[0]?.scope).toEqual({ gaps: [], overlap: null });
    expect(result.recommendations[2]?.scope.overlap).toMatchObject({
      against: a,
      source: "touched",
      witness: paths[0],
    });
    expect(result.skipped.map((item) => item.reason)).toEqual([
      "decision: Review release",
      `Claimed by ${a}`,
      expect.stringContaining("declared api/**"),
      expect.stringContaining("release/docs"),
      "Waiting for release/docs",
    ]);
    expect((await recommend("?limit=1")).recommendations).toEqual(
      result.recommendations.slice(0, 1),
    );
    expect((await call("/backlog/recommend?limit=4")).status).toBe(400);
    expect(await events()).toEqual(before);
    expect(
      (await show()).phases[0]?.entries[0]?.steps.filter((item) => item.status !== "todo"),
    ).toHaveLength(1);
    const b = await start();
    expect((await pickup(b, "release/approve")).status).toBe(409);
    expect((await pickup(b, "release/after")).status).toBe(409);
    expect((await pickup(b, "release/unknown")).status).toBe(404);
    expect(await (await pickup(b, "release/overlap")).json()).toMatchObject({
      picked: { ref: "release/overlap", scope: { overlap: { against: a } } },
    });
  });

  it("serializes exact and next pickups, including replays of both work and no work", async () => {
    const { call, id, events, pickup, start, show } = await setup([
      step,
      { ...step, key: "two" },
      { ...step, key: "three" },
    ]);
    const a = await start();
    const b = await start();
    const key = (await api.createKey(owner, id)).secret;
    expect(
      (await call("/backlog/pickup", { sessionId: a, requestId: randomUUID() }, key)).status,
    ).toBe(403);
    const race = await Promise.all([a, b].map((s) => pickup(s, "release/verify")));
    expect(race.map((r) => r.status).sort()).toEqual([200, 409]);
    const requests = [a, b].map((s) => ({ sessionId: s, requestId: randomUUID() }));
    const next = () =>
      Promise.all(
        requests.map(async (body) =>
          pickupSchema.parse(await (await call("/backlog/pickup", body)).json()),
        ),
      );
    const winners = await next();
    expect(winners.map((w) => w.picked?.ref).sort()).toEqual(["release/three", "release/two"]);
    const before = await events();
    expect((await next()).map((w) => [w.replayed, w.picked?.ref])).toEqual(
      winners.map((w) => [true, w.picked?.ref]),
    );
    expect(await events()).toEqual(before);
    expect((await pickup(a, "release/verify", requests[0]?.requestId)).status).toBe(409);
    const requestId = randomUUID();
    const empty = await (await pickup(a, undefined, requestId)).json();
    expect(empty).toMatchObject({
      picked: null,
      noWork: {
        reason: expect.stringContaining("Claimed"),
        nextCheck: expect.stringContaining("lease"),
      },
    });
    const taskId = winners[0]?.picked?.step.taskId;
    expect((await call(`/tasks/${taskId}/release`, { sessionId: a })).status).toBe(200);
    expect((await pickup(a, undefined, requests[0]?.requestId)).status).toBe(409);
    expect(await (await pickup(a, undefined, requestId)).json()).toMatchObject({
      picked: null,
      replayed: true,
      noWork: empty.noWork,
    });
    expect(
      (await show()).phases[0]?.entries[0]?.steps.find((s) => s.taskId === taskId),
    ).toMatchObject({ status: "in_progress", claim: null });
  });

  it("recovers evidence and the last handoff without letting an expired holder finish", async () => {
    const { call, start, apply, pickup, recommend, events } = await setup([
      { ...step, scopes: ["docs/**", "docs/**"] },
    ]);
    const a = await start();
    const b = await start();
    const requestId = randomUUID();
    const first = pickupSchema.parse(await (await pickup(a, undefined, requestId)).json());
    const taskId = first.picked?.step.taskId;
    expect((await events()).slice(-5)).toEqual([
      "task.claimed",
      "task.started",
      "session.attached",
      "scope.added",
      "backlog.pickup",
    ]);
    expect(await (await call(`/sessions/${a}`)).json()).toMatchObject({
      attachedTaskId: taskId,
      attachedPlanId: first.picked?.entry.planId,
    });
    const done = (sessionId: string) => call(`/tasks/${taskId}/done`, { sessionId });
    expect((await done(a)).status).toBe(409);
    await apply(2, { op: "evidence", key: "release", stepKey: "verify", url });
    await api.testDb.pool.query(
      "update task set lease_expires_at=clock_timestamp()-interval '1 second' where id=$1",
      [taskId],
    );
    expect((await pickup(a, undefined, requestId)).status).toBe(409);
    const resumed = pickupSchema.parse(await (await pickup(b)).json());
    expect(resumed.picked?.step).toMatchObject({
      evidence: [url],
      claim: { sessionId: b },
      status: "in_progress",
      recovery: { sessionId: a },
    });
    expect((await done(a)).status).toBe(409);
    expect((await call(`/sessions/${b}/end`, { summary: "Review remaining checks" })).status).toBe(
      200,
    );
    expect((await recommend()).recommendations[0]).toMatchObject({
      handoff: { summary: "Review remaining checks" },
      step: { status: "in_progress", claim: null, evidence: [url] },
    });
    const c = await start();
    expect((await pickup(c)).status).toBe(200);
    expect((await done(c)).status).toBe(200);
    expect((await recommend()).noWork?.reason).toContain("done");
  });

  it("keeps blocked work out of pickup and requires an explicit start before managed completion", async () => {
    const { call, apply, show, recommend, start, pickup } = await setup([step]);
    const sessionId = await start();
    const taskId = (await show()).phases[0]?.entries[0]?.steps[0]?.taskId;
    const action = (method: string) => call(`/tasks/${taskId}/${method}`, { sessionId });
    await apply(2, { op: "evidence", key: "release", stepKey: "verify", url });
    expect((await action("claim")).status).toBe(200);
    expect((await action("done")).status).toBe(409);
    expect(
      (await call(`/tasks/${taskId}/block`, { sessionId, reason: "Waiting on rollout" })).status,
    ).toBe(200);
    expect((await action("release")).status).toBe(200);
    expect((await recommend()).noWork?.reason).toContain("Waiting on rollout");
    expect((await pickup(sessionId, "release/verify")).status).toBe(409);
    expect((await call("/plans/PLAN-1/status", { status: "paused" })).status).toBe(200);
    expect((await recommend()).noWork?.reason).toContain("paused");
    expect((await action("claim")).status).toBe(409);
    await call("/plans/PLAN-1/status", { status: "active" });
    expect((await action("claim")).status).toBe(200);
    expect((await action("done")).status).toBe(409);
    expect((await action("start")).status).toBe(200);
    expect((await action("done")).status).toBe(200);
  });

  it("rolls back claims, focus, start and Events if expected Scopes cannot fit", async () => {
    const { call, start, pickup, show, events } = await setup([
      { ...step, scopes: ["new/**", "other/**"] },
    ]);
    const sessionId = await start();
    for (let i = 0; i < 31; i++)
      expect(
        (await call(`/sessions/${sessionId}/scopes`, { pattern: `existing/${i}` })).status,
      ).toBe(200);
    const before = await events();
    expect((await pickup(sessionId)).status).toBe(409);
    expect(await events()).toEqual(before);
    expect((await show()).phases[0]?.entries[0]?.steps[0]).toMatchObject({
      status: "todo",
      claim: null,
    });
    expect(await (await call(`/sessions/${sessionId}`)).json()).toMatchObject({
      attachedTaskId: null,
    });
  });

  const binding = {
    repository: "example/app",
    repositoryId: "R_app",
    fields: ["dependencies", "labels", "pulls"],
    key: "github",
  };
  const cursor = "2026-12-15T00:00:00Z";
  const observed = (number: number) => ({
    number,
    issueId: `I_${number}`,
    updatedAt: cursor,
    state: "open",
    title: `Issue ${number}`,
    labels: [],
    pulls: [],
    blockedBy: [],
    externalBlocker: false,
    contentHash: "a".repeat(64),
  });
  const configure = {
    ...binding,
    op: "githubConfigure",
    enabled: true,
    policy: { phase: "now", order: [2], labels: ["critical"] },
  };
  const start = () => ({ op: "githubStart", key: "github", scanId: randomUUID(), force: true });
  it("fences competing GitHub scans, concurrent edits, incomplete observations and changed identities", async () => {
    const { apply, show, call, id } = await project();
    const key = (await api.createKey(owner, id)).secret;
    expect((await apply(1, configure, key)).status).toBe(403);
    expect((await apply(1, configure)).status).toBe(200);
    const attempts = [start(), start()];
    const race = await Promise.all(attempts.map((change) => apply(2, change)));
    expect(race.map((response) => response.status).sort()).toEqual([200, 409]);
    const scanId = (await show()).github?.lease?.id;
    expect(await (await apply(3, start())).json()).toEqual({ changed: false, revision: 3 });
    const sync = { ...binding, op: "githubSync", scanId, cursor, issues: [observed(1)] };
    expect((await apply(3, sync, key)).status).toBe(409);
    expect((await apply(3, { ...sync, repositoryId: "R_other" })).status).toBe(409);
    expect(
      (await apply(3, { ...sync, issues: [{ ...observed(1), body: "private" }] })).status,
    ).toBe(400);
    expect((await apply(3, sync)).status).toBe(200);
    expect(await (await apply(3, sync)).json()).toEqual({ revision: 4, changed: false });
    expect(await (await apply(4, { ...start(), force: false })).json()).toEqual({
      revision: 4,
      changed: false,
    });
    const repair = start();
    expect((await apply(4, repair)).status).toBe(200);
    const finish = { ...sync, scanId: repair.scanId };
    expect((await apply(5, { op: "edit", key: "gh-1", rationale: "Local edit" })).status).toBe(200);
    expect((await apply(5, finish)).status).toBe(409);
    for (const issues of [
      [],
      [observed(2)],
      [{ ...observed(1), issueId: "I_other" }],
      [observed(1), observed(1)],
    ]) {
      expect((await apply(6, { ...finish, issues })).status).toBe(409);
    }
    expect((await apply(6, finish)).status).toBe(200);
    expect((await show()).github?.changes).toEqual([]);
    expect((await show()).phases[0]?.entries[0]?.rationale).toBe("Local edit");
    expect((await (await call("/plans")).json()).items).toHaveLength(1);
  });
  it("ranks actionable issues and preserves a pinned custom verification, approval, evidence and live claim across refresh", async () => {
    const { apply, show, call } = await project();
    const sessionId = randomUUID();
    await call("/sessions", { sessionId, agent: "codex", intent: "Smoke test" });
    let revision = 1;
    async function change(input: unknown) {
      const result = await apply(revision, input);
      expect(result.status, await result.text()).toBe(200);
      revision++;
    }
    await change({
      ...issue,
      source: { repository: binding.repository, number: 1, checkedAt: cursor, state: "open" },
      steps: [{ ...step, gate: { kind: "verification", reason: "Smoke" } }],
    });
    await change(configure);
    const scan = async (issues: unknown[]) => {
      const lease = start();
      await change(lease);
      await change({ ...binding, op: "githubSync", scanId: lease.scanId, issues, cursor });
    };
    const urgent = { ...observed(4), labels: ["critical"] };
    const blocked = { ...observed(2), blockedBy: [3] };
    await scan([observed(1), blocked, observed(3), urgent]);
    const entries = async () => (await show()).phases[0]?.entries ?? [];
    expect((await entries()).map((entry) => entry.key)).toEqual([
      "release",
      "gh-4",
      "gh-3",
      "gh-2",
    ]);
    expect((await entries())[0]?.github?.review).toBe("match");
    const picks = recommendationsSchema.parse(await (await call("/backlog/recommend")).json());
    expect(picks.recommendations[0]?.entry.github?.issueId).toBe("I_4");
    expect(picks.skipped).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ ref: "release/verify", reason: "Review GitHub match" }),
        expect.objectContaining({ ref: "gh-2/plan", reason: "Blocked by GitHub #3" }),
      ]),
    );
    const pickup = await call("/backlog/pickup", {
      sessionId,
      requestId: randomUUID(),
      target: "gh-2/plan",
    });
    expect(pickup.status).toBe(409);
    const blockedId = (await entries())[3]?.steps[0]?.taskId;
    expect((await call(`/tasks/${blockedId}/claim`, { sessionId })).status).toBe(409);
    await change({ op: "githubReviewed", key: "release" });
    const target = { key: "release", stepKey: "verify", url };
    await change({ op: "resolve", ...target });
    await change({ op: "evidence", ...target });
    await change({ op: "move", key: "gh-3", phase: "now", position: 2 });
    const taskId = (await entries())[0]?.steps[0]?.taskId;
    expect((await call(`/tasks/${taskId}/claim`, { sessionId })).status).toBe(200);
    const previous = (await entries())[0]?.steps[0];
    await scan([
      { ...observed(1), state: "closed", pulls: [{ number: 5, state: "merged" }] },
      observed(2),
      observed(3),
      { ...urgent, contentHash: "b".repeat(64) },
    ]);
    expect((await entries()).map((entry) => entry.key)).toEqual([
      "release",
      "gh-3",
      "gh-2",
      "gh-4",
    ]);
    expect((await entries())[0]?.steps).toEqual([previous]);
    expect((await entries())[3]?.github?.review).toBe("scope");
    expect((await show()).refresh?.actionable).toContain("gh-2");
  });
});
