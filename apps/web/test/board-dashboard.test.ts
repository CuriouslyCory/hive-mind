import { randomUUID } from "node:crypto";
import { agentSession, event } from "@hivemind/db/schema";
import { describeDb } from "@hivemind/db/testing";
import { and, eq, like } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  loadActiveThreads,
  loadBacklogPage,
  loadProjectPlan,
  loadScratchpad,
  loadScratchpadList,
  stepBrief,
  threadState,
} from "../src/server/dashboard/board";
import {
  appendNote,
  applyBacklogChange,
  saveScratchpad,
} from "../src/server/dashboard/board-actions";
import { type ApiHarness, createApiHarness, type SignedInUser } from "./support/api";

describe("thread states", () => {
  it("separates live, idle, stale and terminal Sessions", () => {
    expect(threadState("active")).toBe("live");
    expect(threadState("idle")).toBe("idle");
    expect(threadState("stale")).toBe("stale");
    expect(threadState("ended")).toBe("terminal");
    expect(threadState("abandoned")).toBe("terminal");
  });

  it("builds a brief that is plain text and names the pickup command", () => {
    const text = stepBrief({
      ref: "launch/plan",
      entryTitle: "Launch",
      rationale: "Release blocker",
      brief: "Write it",
      finish: "Link it",
      scopes: ["docs/**"],
      requires: ["launch/research"],
      gate: { kind: "decision", reason: "Approve" },
      source: { url: "https://github.com/example/app/issues/42" },
    });
    expect(text).toContain("Issue: https://github.com/example/app/issues/42");
    expect(text).toContain("Expected Scopes: docs/**");
    expect(text).toContain("Gate (decision): Approve");
    expect(text.endsWith("Pick up: hivemind backlog pickup launch/plan")).toBe(true);
  });
});

describeDb("the Project board pages", () => {
  let api: ApiHarness;
  let owner: SignedInUser;
  let outsider: SignedInUser;

  beforeAll(async () => {
    api = await createApiHarness();
    owner = await api.signUp();
    outsider = await api.signUp();
  });

  afterAll(async () => {
    await api?.drop();
  });

  async function post<T = Record<string, unknown>>(path: string, body: unknown): Promise<T> {
    const response = await api.request(path, { token: owner.token, body });
    if (response.status !== 200) throw new Error(`${path}: ${await response.text()}`);
    return (await response.json()) as T;
  }

  async function startSession(projectId: string, agent: string) {
    const { session } = await post<{ session: { id: string } }>(`/projects/${projectId}/sessions`, {
      sessionId: randomUUID(),
      agent,
      intent: `Work as ${agent}`,
      gitBranch: "feat/x",
    });
    return session.id;
  }

  async function backlogProject() {
    const projectId = await api.createProject(owner);
    const apply = (expectedRevision: number, change: unknown) =>
      post<{ revision: number }>(`/projects/${projectId}/backlog`, { expectedRevision, change });
    await apply(0, { op: "phase", key: "now", title: "Now" });
    await apply(1, {
      op: "importIssue",
      key: "launch",
      phase: "now",
      title: "Launch",
      rationale: "Release **blocker**",
      source: {
        repository: "example/app",
        number: 42,
        state: "open",
        checkedAt: "2026-01-01T00:00:00Z",
      },
    });
    await apply(2, {
      op: "importIssue",
      key: "docs",
      phase: "now",
      title: "Docs",
      rationale: "Independent",
      steps: [{ key: "verify", brief: "Read the guide", finish: "Link it", scopes: ["docs/**"] }],
    });
    return projectId;
  }

  async function showBacklog(projectId: string) {
    const response = await api.request(`/projects/${projectId}/scratchpads/issues-backlog`, {
      token: owner.token,
    });
    const { view } = (await response.json()) as {
      view: {
        revision: number;
        phases: {
          entries: {
            key: string;
            steps: { key: string; taskId: string; status: string }[];
          }[];
        }[];
      };
    };
    return view;
  }

  describe("active threads", () => {
    it("shows live, idle and stale Sessions with claims, issues and handoffs", async () => {
      const projectId = await backlogProject();
      const backlog = await showBacklog(projectId);
      const planTask = backlog.phases[0]?.entries[0]?.steps[0]?.taskId as string;
      const live = await startSession(projectId, "live-agent");
      const idle = await startSession(projectId, "idle-agent");
      const stale = await startSession(projectId, "stale-agent");
      const ended = await startSession(projectId, "ended-agent");
      await post(`/projects/${projectId}/tasks/${planTask}/claim`, { sessionId: live });
      await post(`/projects/${projectId}/sessions/${live}/attach`, {
        planRef: "PLAN-1",
        taskId: planTask,
      });
      await post(`/projects/${projectId}/sessions/${idle}/heartbeat`, { status: "idle" });
      await post(`/projects/${projectId}/sessions/${ended}/end`, { summary: "Handed **off**." });
      await api.testDb.db
        .update(agentSession)
        .set({ lastHeartbeatAt: new Date(Date.now() - 10 * 60 * 1000) })
        .where(eq(agentSession.id, stale));

      const { data } = await loadActiveThreads(api.testDb.db, owner.id, projectId);
      if (!data) throw new Error("no page");
      const states = Object.fromEntries(data.threads.items.map((t) => [t.agent, t.state]));
      expect(states).toEqual({
        "live-agent": "live",
        "idle-agent": "idle",
        "stale-agent": "stale",
      });
      const liveThread = data.threads.items.find((t) => t.id === live);
      expect(liveThread?.claims.items).toHaveLength(1);
      expect(liveThread?.claims.items[0]?.usable).toBe(true);
      expect(data.overlaps.complete).toBe(false);
      expect(liveThread).toMatchObject({ overlapCount: 0, overlapCountComplete: false });
      expect(liveThread?.issues).toEqual([
        {
          ref: "launch/plan",
          entryTitle: "Launch",
          source: {
            repository: "example/app",
            number: 42,
            url: "https://github.com/example/app/issues/42",
            state: "open",
          },
        },
      ]);
      expect(liveThread?.gitBranch).toBe("feat/x");
      expect(data.handoffs.items.map((h) => [h.agent, h.summary])).toEqual([
        ["ended-agent", "Handed **off**."],
      ]);
    });

    it("hides a Project from a User who is not a Member", async () => {
      const projectId = await api.createProject(owner);
      expect((await loadActiveThreads(api.testDb.db, outsider.id, projectId)).data).toBeNull();
      expect((await loadBacklogPage(api.testDb.db, outsider.id, projectId)).data).toBeNull();
      expect((await loadProjectPlan(api.testDb.db, outsider.id, projectId)).data).toBeNull();
      expect((await loadScratchpadList(api.testDb.db, outsider.id, projectId)).data).toBeNull();
    });
  });

  describe("the Project plan and scratchpads", () => {
    it("saves at the expected revision and returns the newer text on a conflict", async () => {
      const projectId = await api.createProject(owner);
      const first = await saveScratchpad(api.testDb.db, owner.id, {
        projectId,
        padRef: "project-plan",
        expectedRevision: 0,
        body: "Goal: ship.",
      });
      expect(first).toEqual({ ok: true, revision: 1, changed: true });

      const stale = await saveScratchpad(api.testDb.db, owner.id, {
        projectId,
        padRef: "project-plan",
        expectedRevision: 0,
        body: "Goal: something else.",
      });
      expect(stale).toMatchObject({
        ok: false,
        kind: "conflict",
        current: { revision: 1, body: "Goal: ship." },
      });

      const recovered = await saveScratchpad(api.testDb.db, owner.id, {
        projectId,
        padRef: "project-plan",
        expectedRevision: 1,
        body: "Goal: ship, then something else.",
      });
      expect(recovered).toEqual({ ok: true, revision: 2, changed: true });

      const { data } = await loadProjectPlan(api.testDb.db, owner.id, projectId);
      expect(data?.scratchpad.body).toBe("Goal: ship, then something else.");
      expect(data?.revisions.items.map((r) => r.revision)).toEqual([2, 1]);
      expect(data?.scratchpad.updatedBy).toMatchObject({ kind: "user", userId: owner.id });

      const events = await api.testDb.db
        .select({ type: event.type })
        .from(event)
        .where(and(eq(event.projectId, projectId), like(event.type, "scratchpad.%")));
      expect(events.map((row) => row.type)).toEqual(["scratchpad.updated", "scratchpad.updated"]);
    });

    it("stores a retried note once and keeps concurrent notes", async () => {
      const projectId = await api.createProject(owner);
      const noteId = randomUUID();
      const input = { projectId, padRef: "project-plan", noteId, text: "First" };
      expect(await appendNote(api.testDb.db, owner.id, input)).toEqual({ ok: true, created: true });
      expect(await appendNote(api.testDb.db, owner.id, input)).toEqual({
        ok: true,
        created: false,
      });
      await Promise.all(
        ["A", "B"].map((text) =>
          appendNote(api.testDb.db, owner.id, {
            projectId,
            padRef: "project-plan",
            noteId: randomUUID(),
            text,
          }),
        ),
      );
      const { data } = await loadProjectPlan(api.testDb.db, owner.id, projectId);
      expect(data?.notes.items.map((note) => note.text).sort()).toEqual(["A", "B", "First"]);
    });

    it("keeps two Projects' scratchpads with the same key apart", async () => {
      const projectA = await api.createProject(owner);
      const projectB = await api.createProject(owner);
      for (const [projectId, body] of [
        [projectA, "Body A"],
        [projectB, "Body B"],
      ] as const) {
        await post(`/projects/${projectId}/scratchpads`, {
          scratchpadId: randomUUID(),
          key: "release",
          title: "Release",
          body,
          pinned: true,
        });
      }
      const a = await loadScratchpad(api.testDb.db, owner.id, projectA, "release");
      const b = await loadScratchpad(api.testDb.db, owner.id, projectB, "release");
      expect(a.data?.scratchpad.body).toBe("Body A");
      expect(b.data?.scratchpad.body).toBe("Body B");
      expect(a.data?.scratchpad.pinnedPosition).toBe(1);

      const foreignId = b.data?.scratchpad.id as string;
      expect((await loadScratchpad(api.testDb.db, owner.id, projectA, foreignId)).data).toBeNull();
      const write = await saveScratchpad(api.testDb.db, owner.id, {
        projectId: projectA,
        padRef: foreignId,
        expectedRevision: 1,
        body: "Taken",
      });
      expect(write).toMatchObject({ ok: false, kind: "denied" });
      expect(
        (await loadScratchpad(api.testDb.db, owner.id, projectB, "release")).data?.scratchpad.body,
      ).toBe("Body B");

      const list = await loadScratchpadList(api.testDb.db, owner.id, projectA);
      expect(list.data?.open.items.map((pad) => pad.key)).toEqual(["release"]);
    });

    it("pages archived scratchpads by key", async () => {
      const projectId = await api.createProject(owner);
      for (const key of ["alpha", "beta", "gamma"]) {
        await post(`/projects/${projectId}/scratchpads`, {
          scratchpadId: randomUUID(),
          key,
          title: key,
        });
        await post(`/projects/${projectId}/scratchpads/${key}/archive`, { expectedRevision: 1 });
      }
      const first = await loadScratchpadList(api.testDb.db, owner.id, projectId);
      expect(first.data?.archived).toMatchObject({ complete: true, nextCursor: null });
      expect(first.data?.archived.items.map((pad) => pad.key)).toEqual(["alpha", "beta", "gamma"]);

      const after = await loadScratchpadList(api.testDb.db, owner.id, projectId, {
        archived: "alpha",
      });
      expect(after.data?.archived.items.map((pad) => pad.key)).toEqual(["beta", "gamma"]);
    });

    it("refuses writes from a User who is not a Member", async () => {
      const projectId = await api.createProject(owner);
      const save = await saveScratchpad(api.testDb.db, outsider.id, {
        projectId,
        padRef: "project-plan",
        expectedRevision: 0,
        body: "Mine now",
      });
      expect(save).toMatchObject({ ok: false, kind: "denied" });
      const note = await appendNote(api.testDb.db, outsider.id, {
        projectId,
        padRef: "project-plan",
        noteId: randomUUID(),
        text: "Hi",
      });
      expect(note).toMatchObject({ ok: false, kind: "denied" });
    });

    it("rejects malformed input before writing", async () => {
      const result = await saveScratchpad(api.testDb.db, owner.id, {
        projectId: "not-a-uuid",
        padRef: "project-plan",
        expectedRevision: 0,
        body: "x",
      });
      expect(result).toMatchObject({ ok: false, kind: "invalid" });
    });
  });

  describe("issues and backlog", () => {
    it("lists ready options with copyable briefs and moves entries at the expected revision", async () => {
      const projectId = await backlogProject();
      const { data } = await loadBacklogPage(api.testDb.db, owner.id, projectId);
      if (!data) throw new Error("no page");
      expect(data.recommendations.recommendations.map((pick) => pick.ref)).toEqual([
        "docs/verify",
        "launch/plan",
      ]);
      expect(data.briefs["docs/verify"]).toContain("Pick up: hivemind backlog pickup docs/verify");

      const moved = await applyBacklogChange(api.testDb.db, owner.id, {
        projectId,
        expectedRevision: data.backlog.revision,
        change: { op: "move", key: "docs", phase: "now", position: 1 },
      });
      expect(moved).toEqual({ ok: true, revision: data.backlog.revision + 1, changed: true });
      const after = await showBacklog(projectId);
      expect(after.phases[0]?.entries.map((entry) => entry.key)).toEqual(["docs", "launch"]);

      const stale = await applyBacklogChange(api.testDb.db, owner.id, {
        projectId,
        expectedRevision: data.backlog.revision,
        change: { op: "move", key: "launch", phase: "now", position: 1 },
      });
      expect(stale).toMatchObject({ ok: false, kind: "conflict" });
    });

    it("records a gate decision as the User and refuses other operations", async () => {
      const projectId = await backlogProject();
      const backlog = await showBacklog(projectId);
      const planTask = backlog.phases[0]?.entries[0]?.steps[0]?.taskId as string;
      const sessionId = await startSession(projectId, "planner");
      await post(`/projects/${projectId}/tasks/${planTask}/claim`, { sessionId });
      await post(`/projects/${projectId}/tasks/${planTask}/start`, { sessionId });
      let revision = backlog.revision;
      ({ revision } = await post<{ revision: number }>(`/projects/${projectId}/backlog`, {
        expectedRevision: revision,
        change: {
          op: "evidence",
          key: "launch",
          stepKey: "plan",
          url: "https://example.com/plan",
        },
      }));
      await post(`/projects/${projectId}/tasks/${planTask}/done`, { sessionId });

      const refused = await applyBacklogChange(api.testDb.db, owner.id, {
        projectId,
        expectedRevision: revision,
        change: { op: "phase", key: "later", title: "Later" },
      });
      expect(refused).toMatchObject({ ok: false, kind: "invalid" });

      const resolved = await applyBacklogChange(api.testDb.db, owner.id, {
        projectId,
        expectedRevision: revision,
        change: {
          op: "resolve",
          key: "launch",
          stepKey: "implement",
          url: "https://example.com/approved",
        },
      });
      expect(resolved).toEqual({ ok: true, revision: revision + 1, changed: true });
      const { data } = await loadBacklogPage(api.testDb.db, owner.id, projectId);
      const implement = data?.backlog.phases[0]?.entries
        .find((entry) => entry.key === "launch")
        ?.steps.find((step) => step.key === "implement");
      expect(implement?.resolution).toMatchObject({
        userId: owner.id,
        url: "https://example.com/approved",
        revision: revision + 1,
      });
      expect(data?.resolvers[owner.id]).toBe(owner.name);

      const outsiderWrite = await applyBacklogChange(api.testDb.db, outsider.id, {
        projectId,
        expectedRevision: revision + 1,
        change: { op: "move", key: "docs", phase: "now", position: 1 },
      });
      expect(outsiderWrite).toMatchObject({ ok: false, kind: "denied" });
    });
  });
});
