import {
  appendScratchpadNoteOutputSchema,
  BUILT_IN_SCRATCHPAD_KEYS,
  MAX_OPEN_SCRATCHPADS as CONTRACT_MAX_OPEN,
  MAX_PINNED_SCRATCHPADS as CONTRACT_MAX_PINNED,
  MAX_SCRATCHPAD_REVISION as CONTRACT_MAX_REVISION,
  createPlanOutputSchema,
  createScratchpadOutputSchema,
  getScratchpadOutputSchema,
  MAX_SCRATCHPAD_BODY_BYTES,
  type ProjectKeyPermission,
  projectBriefingSchema,
  scratchpadChangeOutputSchema,
  scratchpadNotePageSchema,
  scratchpadPageSchema,
  scratchpadRevisionPageSchema,
} from "@hivemind/contract";
import {
  builtInScratchpadId,
  BUILT_IN_SCRATCHPAD_KEYS as DB_BUILT_IN_KEYS,
  MAX_OPEN_SCRATCHPADS,
  MAX_PINNED_SCRATCHPADS,
  MAX_SCRATCHPAD_REVISION,
} from "@hivemind/db";
import { agentSession, event } from "@hivemind/db/schema";
import { describeDb } from "@hivemind/db/testing";
import { call as callProcedure } from "@orpc/server";
import { and, eq, like } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { authorizeProject } from "../src/server/api/coordination-auth";
import type { ProjectKeyPrincipal } from "../src/server/api/principal";
import { getProjectBriefing, getScratchpad } from "../src/server/api/scratchpads";
import {
  type ApiHarness,
  createApiHarness,
  errorCode,
  type RequestOptions,
  type SignedInUser,
} from "./support/api";

describe("scratchpad limits", () => {
  it("agree between the contract and the database", () => {
    expect([...DB_BUILT_IN_KEYS]).toEqual([...BUILT_IN_SCRATCHPAD_KEYS]);
    expect(MAX_OPEN_SCRATCHPADS).toBe(CONTRACT_MAX_OPEN);
    expect(MAX_PINNED_SCRATCHPADS).toBe(CONTRACT_MAX_PINNED);
    expect(MAX_SCRATCHPAD_REVISION).toBe(CONTRACT_MAX_REVISION);
  });
});

describeDb("/api/v1 scratchpads", () => {
  let api: ApiHarness;
  let owner: SignedInUser;
  let outsider: SignedInUser;
  let projectA: string;
  let projectB: string;
  let keyA: { id: string; secret: string };
  let keyB: { id: string; secret: string };

  beforeAll(async () => {
    api = await createApiHarness();
    owner = await api.signUp();
    outsider = await api.signUp();
    projectA = await api.createProject(owner);
    projectB = await api.createProject(owner);
    keyA = await api.createKey(owner, projectA);
    keyB = await api.createKey(owner, projectB);
  });

  afterAll(async () => {
    await api?.drop();
  });

  const uuid = () => crypto.randomUUID();

  function call(token: string, path: string, options: Omit<RequestOptions, "token"> = {}) {
    return api.request(path, { ...options, token });
  }

  async function ok<T>(response: Response, schema: { parse: (value: unknown) => T }): Promise<T> {
    if (response.status !== 200) throw new Error(`${response.status}: ${await response.text()}`);
    return schema.parse(await response.json());
  }

  async function createPad(
    token: string,
    projectId: string,
    key: string,
    body: Record<string, unknown> = {},
  ) {
    const response = await call(token, `/projects/${projectId}/scratchpads`, {
      body: { scratchpadId: uuid(), key, title: key, ...body },
    });
    return (await ok(response, createScratchpadOutputSchema)).scratchpad;
  }

  async function scratchpadEvents(projectId: string) {
    return api.testDb.db
      .select({ type: event.type, payload: event.payload })
      .from(event)
      .where(and(eq(event.projectId, projectId), like(event.type, "scratchpad.%")))
      .orderBy(event.seq);
  }

  describe("access", () => {
    async function routes(projectId: string) {
      const key = `pad-${uuid().slice(0, 8)}`;
      const pad = await createPad(owner.token, projectId, key);
      const base = `/projects/${projectId}/scratchpads`;
      const routes: Record<string, Omit<RequestOptions, "token"> & { path: string }> = {
        listScratchpads: { path: base },
        listArchived: { path: `${base}?state=archived` },
        createScratchpad: {
          path: base,
          body: { scratchpadId: uuid(), key: `n-${uuid().slice(0, 8)}`, title: "N" },
        },
        getScratchpad: { path: `${base}/${key}` },
        getActiveThreads: { path: `${base}/active-threads` },
        getProjectPlan: { path: `${base}/project-plan` },
        updateScratchpad: {
          path: `${base}/${pad.id}`,
          method: "PATCH",
          body: { expectedRevision: 1, body: "Edited" },
        },
        pinScratchpad: { path: `${base}/${key}/pin`, body: { pinned: true } },
        listNotes: { path: `${base}/${key}/notes` },
        appendNote: { path: `${base}/${key}/notes`, body: { noteId: uuid(), text: "Note" } },
        listRevisions: { path: `${base}/${key}/revisions` },
        archiveScratchpad: { path: `${base}/${key}/archive`, body: { expectedRevision: 2 } },
        getProjectBriefing: { path: `/projects/${projectId}/briefing` },
      };
      return routes;
    }

    const callers: [string, () => string, () => string, number][] = [
      ["an organization owner", () => owner.token, () => projectA, 200],
      ["a non-member", () => outsider.token, () => projectA, 404],
      ["the Project's own key", () => keyA.secret, () => projectA, 200],
      ["another Project's key", () => keyB.secret, () => projectA, 404],
    ];

    for (const [who, token, projectId, status] of callers) {
      it(`answers ${status} to ${who} on every route`, async () => {
        for (const [operation, route] of Object.entries(await routes(projectId()))) {
          const response = await call(token(), route.path, route);
          expect([operation, response.status]).toEqual([operation, status]);
          if (status === 404) expect(await errorCode(response)).toBe("NOT_FOUND");
        }
      });
    }

    it("reads the backlog without Scope access while the composite briefing still requires it", async () => {
      const principal: ProjectKeyPrincipal = {
        kind: "projectKey",
        keyId: keyA.id,
        organizationId: owner.organizationId,
        projectId: projectA,
        permissions: [
          "project:read",
          "scratchpad:read",
          "plan:read",
          "task:read",
          "session:read",
          "event:read",
        ],
      };
      const context = {
        principal,
        db: api.testDb.db,
        auth: api.auth,
        serverHeaders: new Headers(),
      };
      const id = projectA;
      await expect(
        callProcedure(getScratchpad, { id, padRef: "issues-backlog" }, { context }),
      ).resolves.toMatchObject({ view: { kind: "issues_backlog", revision: 0 } });
      await expect(callProcedure(getProjectBriefing, { id }, { context })).rejects.toMatchObject({
        code: "FORBIDDEN",
        message: expect.stringContaining("scope:read"),
      });
    });

    it("refuses a Project key without the scratchpad permissions with 403, after Project access", async () => {
      const limited: ProjectKeyPrincipal = {
        kind: "projectKey",
        keyId: keyA.id,
        organizationId: owner.organizationId,
        projectId: projectA,
        permissions: ["project:read", "plan:read"],
      };
      const attempt = (projectId: string, permissions: ProjectKeyPermission[]) =>
        authorizeProject(api.testDb.db, limited, projectId, permissions).catch(
          (error: unknown) => error,
        );
      expect(await attempt(projectA, ["scratchpad:read"])).toMatchObject({
        code: "FORBIDDEN",
        status: 403,
      });
      expect(await attempt(projectB, ["scratchpad:write"])).toMatchObject({ code: "NOT_FOUND" });
    });
  });

  describe("Projects", () => {
    it("keep the same keys apart, and reveal nothing through foreign ids or links", async () => {
      const padA = await createPad(owner.token, projectA, "shared", { body: "A secret" });
      const padB = await createPad(owner.token, projectB, "shared", { body: "B secret" });
      await ok(
        await call(owner.token, `/projects/${projectA}/scratchpads/shared/pin`, {
          body: { pinned: true },
        }),
        scratchpadChangeOutputSchema,
      );
      const readA = await ok(
        await call(keyA.secret, `/projects/${projectA}/scratchpads/shared`),
        getScratchpadOutputSchema,
      );
      const readB = await ok(
        await call(keyB.secret, `/projects/${projectB}/scratchpads/shared`),
        getScratchpadOutputSchema,
      );
      expect([readA.scratchpad.id, readA.scratchpad.body, readA.scratchpad.pinned]).toEqual([
        padA.id,
        "A secret",
        true,
      ]);
      expect([readB.scratchpad.id, readB.scratchpad.body, readB.scratchpad.pinned]).toEqual([
        padB.id,
        "B secret",
        false,
      ]);

      const before = await scratchpadEvents(projectB);
      for (const [path, options] of [
        [`/projects/${projectB}/scratchpads/${padA.id}`, {}],
        [`/projects/${projectB}/scratchpads/${padA.id}/notes`, {}],
        [`/projects/${projectB}/scratchpads/${padA.id}/revisions`, {}],
        [
          `/projects/${projectB}/scratchpads/${padA.id}`,
          { method: "PATCH", body: { expectedRevision: 1, body: "x" } },
        ],
        [
          `/projects/${projectB}/scratchpads/${padA.id}/notes`,
          { body: { noteId: uuid(), text: "x" } },
        ],
        [`/projects/${projectB}/scratchpads/${builtInScratchpadId(projectA, "project-plan")}`, {}],
      ] as const) {
        const response = await call(keyB.secret, path, options);
        expect([path, response.status]).toEqual([path, 404]);
        expect(await errorCode(response)).toBe("NOT_FOUND");
      }

      const planA = await ok(
        await call(owner.token, `/projects/${projectA}/plans`, {
          body: { planId: uuid(), title: "A plan" },
        }),
        createPlanOutputSchema,
      );
      const [sessionA] = await api.testDb.db
        .insert(agentSession)
        .values({
          projectId: projectA,
          ownerKind: "user",
          userId: owner.id,
          agent: "test",
          intent: "A",
          creationFingerprint: "0".repeat(64),
        })
        .returning();
      for (const link of [
        { kind: "plan", planRef: planA.plan.id },
        { kind: "session", sessionId: sessionA?.id },
      ]) {
        const response = await call(keyB.secret, `/projects/${projectB}/scratchpads/shared`, {
          method: "PATCH",
          body: { expectedRevision: 1, links: [link] },
        });
        expect(response.status).toBe(404);
        const body = await response.text();
        expect(body).not.toContain("A plan");
        expect(body).not.toContain(planA.plan.id);
      }
      const reused = await call(keyB.secret, `/projects/${projectB}/scratchpads`, {
        body: { scratchpadId: padA.id, key: "other", title: "Other" },
      });
      expect(reused.status).toBe(404);
      expect(await scratchpadEvents(projectB)).toEqual(before);
    });

    it("give every Project the built-ins with zero setup", async () => {
      const fresh = await api.createProject(owner);
      const page = await ok(
        await call(owner.token, `/projects/${fresh}/scratchpads`),
        scratchpadPageSchema,
      );
      expect(page.items.map((item) => [item.key, item.title, item.writable])).toEqual([
        ["active-threads", "Active threads", false],
        ["project-plan", "Project plan", true],
        ["issues-backlog", "Issues & backlog", false],
      ]);
      const briefing = await ok(
        await call(owner.token, `/projects/${fresh}/briefing`),
        projectBriefingSchema,
      );
      expect(briefing.projectPlan.scratchpad).toMatchObject({
        id: builtInScratchpadId(fresh, "project-plan"),
        revision: 0,
        body: null,
      });
      expect(briefing.activeThreads.view.threads.items).toEqual([]);
      expect(briefing.pinned.items).toEqual([]);
    });
  });

  describe("writes", () => {
    it("answers a stale edit with 409 and the reread path, writing no Event", async () => {
      const pad = await createPad(owner.token, projectA, "stale");
      const path = `/projects/${projectA}/scratchpads/${pad.id}`;
      await ok(
        await call(owner.token, path, {
          method: "PATCH",
          body: { expectedRevision: 1, title: "Renamed", body: "First" },
        }),
        scratchpadChangeOutputSchema,
      );
      const before = await scratchpadEvents(projectA);
      const stale = await call(owner.token, path, {
        method: "PATCH",
        body: { expectedRevision: 1, body: "Second" },
      });
      expect(stale.status).toBe(409);
      const error = (await stale.json()) as { code: string; message: string };
      expect(error.code).toBe("CONFLICT");
      expect(error.message).toContain("revision 2");
      expect(error.message).toContain("hivemind pad show stale");
      expect(await scratchpadEvents(projectA)).toEqual(before);
      const read = await ok(await call(owner.token, path), getScratchpadOutputSchema);
      expect(read.scratchpad).toMatchObject({
        id: pad.id,
        key: "stale",
        title: "Renamed",
        body: "First",
        revision: 2,
      });
    });

    it("replays a retried create and note, and refuses one with other input", async () => {
      const scratchpadId = uuid();
      const body = { scratchpadId, key: "retry", title: "Retry" };
      const path = `/projects/${projectA}/scratchpads`;
      const first = await ok(await call(keyA.secret, path, { body }), createScratchpadOutputSchema);
      const again = await ok(await call(keyA.secret, path, { body }), createScratchpadOutputSchema);
      expect([first.created, again.created]).toEqual([true, false]);
      expect(again.scratchpad).toEqual(first.scratchpad);
      const changed = await call(keyA.secret, path, { body: { ...body, title: "Other" } });
      expect(changed.status).toBe(409);
      const byUser = await call(owner.token, path, { body });
      expect(byUser.status).toBe(409);

      const note = { noteId: uuid(), text: "Once" };
      const notes = `${path}/retry/notes`;
      const [a, b] = await Promise.all([
        call(keyA.secret, notes, { body: note }),
        call(keyA.secret, notes, { body: note }),
      ]);
      const results = [
        await ok(a, appendScratchpadNoteOutputSchema),
        await ok(b, appendScratchpadNoteOutputSchema),
      ];
      expect(results.map((result) => result.created).sort()).toEqual([false, true]);
      const page = await ok(await call(keyA.secret, notes), scratchpadNotePageSchema);
      expect(page.items.map((item) => item.text)).toEqual(["Once"]);
      expect(page.items[0]?.actor).toEqual({ kind: "project_key", keyId: keyA.id });
    });

    it("keeps archived history readable and refuses changes to it", async () => {
      await createPad(owner.token, projectA, "done", { body: "Kept" });
      const base = `/projects/${projectA}/scratchpads/done`;
      await ok(
        await call(owner.token, `${base}/notes`, { body: { noteId: uuid(), text: "Evidence" } }),
        appendScratchpadNoteOutputSchema,
      );
      const missing = await call(owner.token, `${base}/archive`, { body: {} });
      expect(missing.status).toBe(400);
      const archived = await ok(
        await call(owner.token, `${base}/archive`, { body: { expectedRevision: 1 } }),
        scratchpadChangeOutputSchema,
      );
      expect(archived.scratchpad).toMatchObject({ revision: 2, writable: false, pinned: false });
      expect(archived.scratchpad.archivedAt).not.toBeNull();
      for (const [path, options] of [
        [base, { method: "PATCH", body: { expectedRevision: 2, body: "x" } }],
        [`${base}/notes`, { body: { noteId: uuid(), text: "late" } }],
        [`${base}/pin`, { body: { pinned: true } }],
      ] as const) {
        expect((await call(owner.token, path, options)).status).toBe(409);
      }
      const read = await ok(await call(owner.token, base), getScratchpadOutputSchema);
      expect(read.scratchpad.body).toBe("Kept");
      const notes = await ok(await call(owner.token, `${base}/notes`), scratchpadNotePageSchema);
      expect(notes.items.map((item) => item.text)).toEqual(["Evidence"]);
      const history = await ok(
        await call(owner.token, `${base}/revisions`),
        scratchpadRevisionPageSchema,
      );
      expect(history.items.map((item) => [item.revision, item.change])).toEqual([
        [2, "archived"],
        [1, "created"],
      ]);
      const listed = await ok(
        await call(owner.token, `/projects/${projectA}/scratchpads?state=archived`),
        scratchpadPageSchema,
      );
      expect(listed.items.map((item) => item.key)).toContain("done");
      const reuse = await call(owner.token, `/projects/${projectA}/scratchpads`, {
        body: { scratchpadId: uuid(), key: "done", title: "Again" },
      });
      expect(reuse.status).toBe(409);
    });

    it("refuses built-in keys, read-only built-ins and a Project plan title with 400", async () => {
      const base = `/projects/${projectA}/scratchpads`;
      for (const key of BUILT_IN_SCRATCHPAD_KEYS) {
        const response = await call(owner.token, base, {
          body: { scratchpadId: uuid(), key, title: "Mine" },
        });
        expect([key, response.status]).toEqual([key, 400]);
      }
      for (const [path, options] of [
        [`${base}/active-threads`, { method: "PATCH", body: { expectedRevision: 0, body: "x" } }],
        [`${base}/issues-backlog/notes`, { body: { noteId: uuid(), text: "x" } }],
        [`${base}/project-plan/pin`, { body: { pinned: true } }],
        [`${base}/project-plan/archive`, { body: { expectedRevision: 0 } }],
        [`${base}/project-plan`, { method: "PATCH", body: { expectedRevision: 0, title: "x" } }],
        [`${base}/project-plan/pin`, { body: { pinned: false, position: 2 } }],
      ] as const) {
        const response = await call(owner.token, path, options);
        expect([path, response.status]).toEqual([path, 400]);
      }
    });

    it("answers 413 when JSON escaping makes a valid body exceed 16 KiB", async () => {
      await createPad(owner.token, projectA, "quotes");
      const before = await scratchpadEvents(projectA);
      const response = await call(owner.token, `/projects/${projectA}/scratchpads/quotes`, {
        method: "PATCH",
        body: { expectedRevision: 1, body: '"'.repeat(MAX_SCRATCHPAD_BODY_BYTES) },
      });
      expect(response.status).toBe(413);
      expect(await scratchpadEvents(projectA)).toEqual(before);
    });
  });

  describe("pages", () => {
    it("page the open list in briefing order and reject a cursor from elsewhere", async () => {
      const project = await api.createProject(owner);
      for (const key of ["c", "a", "b"]) await createPad(owner.token, project, key);
      await call(owner.token, `/projects/${project}/scratchpads/b/pin`, { body: { pinned: true } });
      const keys: string[] = [];
      let cursor: string | null = null;
      do {
        const query: string = cursor ? `&cursor=${cursor}` : "";
        const page = await ok(
          await call(owner.token, `/projects/${project}/scratchpads?limit=2${query}`),
          scratchpadPageSchema,
        );
        keys.push(...page.items.map((item) => item.key));
        cursor = page.nextCursor;
        if (cursor) {
          for (const elsewhere of [
            `/projects/${projectA}/scratchpads?cursor=${cursor}`,
            `/projects/${project}/scratchpads?state=archived&cursor=${cursor}`,
          ]) {
            expect((await call(owner.token, elsewhere)).status).toBe(400);
          }
        }
      } while (cursor);
      expect(keys).toEqual([...BUILT_IN_SCRATCHPAD_KEYS, "b", "a", "c"]);
      expect(
        (await call(owner.token, `/projects/${project}/scratchpads?cursor=bogus`)).status,
      ).toBe(400);
    });
  });

  describe("the briefing", () => {
    it("shows the Project plan, live work and pinned pads in one read", async () => {
      const project = await api.createProject(owner);
      const key = await api.createKey(owner, project);
      const plan = await ok(
        await call(owner.token, `/projects/${project}/plans`, {
          body: { planId: uuid(), title: "Ship scratchpads", status: "active" },
        }),
        createPlanOutputSchema,
      );
      await call(owner.token, `/projects/${project}/plans/${plan.plan.key}/decisions`, {
        body: { eventId: uuid(), text: "Group threads by Session." },
      });
      const [live] = await api.testDb.db
        .insert(agentSession)
        .values({
          projectId: project,
          ownerKind: "key",
          keyId: key.id,
          agent: "claude-code",
          intent: "Write the CLI",
          creationFingerprint: "0".repeat(64),
        })
        .returning();
      const pad = await call(key.secret, `/projects/${project}/scratchpads`, {
        body: {
          scratchpadId: uuid(),
          key: "release",
          title: "Release",
          pinned: true,
          sessionId: live?.id,
          links: [
            { kind: "plan", planRef: plan.plan.key },
            { kind: "url", url: "https://github.com/CuriouslyCory/hive-mind/issues/57" },
          ],
        },
      });
      expect((await ok(pad, createScratchpadOutputSchema)).scratchpad.links).toEqual([
        { kind: "plan", planId: plan.plan.id, planKey: plan.plan.key },
        { kind: "url", url: "https://github.com/CuriouslyCory/hive-mind/issues/57" },
      ]);
      await ok(
        await call(owner.token, `/projects/${project}/scratchpads/project-plan`, {
          method: "PATCH",
          body: { expectedRevision: 0, body: "## Goals\n\nShip #57." },
        }),
        scratchpadChangeOutputSchema,
      );
      const briefing = await ok(
        await call(key.secret, `/projects/${project}/briefing`),
        projectBriefingSchema,
      );
      expect(briefing.projectPlan.scratchpad).toMatchObject({
        body: "## Goals\n\nShip #57.",
        revision: 1,
      });
      expect(briefing.projectPlan.view.plans.items.map((item) => item.key)).toEqual([
        plan.plan.key,
      ]);
      expect(briefing.projectPlan.view.decisions.items.map((item) => item.text)).toEqual([
        "Group threads by Session.",
      ]);
      expect(
        briefing.activeThreads.view.threads.items.map((thread) => [
          thread.groupBy,
          thread.groupId,
          thread.sessions.map((entry) => entry.session.intent),
        ]),
      ).toEqual([["session", live?.id, ["Write the CLI"]]]);
      expect(briefing.pinned.items.map((item) => [item.key, item.updatedSessionId])).toEqual([
        ["release", live?.id],
      ]);
      expect(briefing.issuesBacklog.view).toMatchObject({
        kind: "issues_backlog",
        available: true,
        revision: 0,
        phases: [],
      });
    });
  });
});
