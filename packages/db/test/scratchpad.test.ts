import { randomUUID } from "node:crypto";
import { and, eq, like } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { ProjectAccessLostError } from "../src/coordination.ts";
import { createDb, type Db } from "../src/index.ts";
import { createPlan, type PlanWriter, recordPlanDecision } from "../src/plan.ts";
import type { Principal } from "../src/principal.ts";
import { event } from "../src/schema/event.ts";
import {
  appendScratchpadNote,
  archiveScratchpad,
  BUILT_IN_ID_RESERVED_MESSAGE,
  builtInScratchpadId,
  createScratchpad,
  getProjectBriefing,
  getScratchpad,
  listScratchpadNotes,
  listScratchpadRevisions,
  listScratchpads,
  MAX_PINNED_SCRATCHPADS,
  pinScratchpad,
  scratchpadSortKey,
  updateScratchpad,
} from "../src/scratchpad.ts";
import { createTestDatabase, describeDb, type TestDatabase } from "../src/testing/harness.ts";
import {
  insertProject,
  insertProjectKey,
  insertSession,
  insertTask,
  insertUser,
} from "./support/fixtures.ts";

let testDb: TestDatabase;
let pools: pg.Pool[];
let dbs: Db[];

beforeAll(async () => {
  if (!process.env.TEST_DATABASE_URL) return;
  testDb = await createTestDatabase();
  pools = Array.from({ length: 6 }, () => new pg.Pool({ connectionString: testDb.url, max: 1 }));
  dbs = pools.map((pool) => createDb(pool));
});

afterAll(async () => {
  await Promise.all((pools ?? []).map((pool) => pool.end()));
  await testDb?.drop();
});

async function setup() {
  const { project, user } = await insertProject(testDb.db);
  const principal: Principal = { kind: "user", userId: user.id };
  const writer: PlanWriter = { projectId: project.id, principal };
  return { project, principal, writer };
}

async function newPad(writer: PlanWriter, key: string, values: { body?: string } = {}) {
  const outcome = await createScratchpad(testDb.db, {
    ...writer,
    id: randomUUID(),
    key,
    title: key,
    ...values,
  });
  if (outcome.status !== "created") throw new Error(`createScratchpad: ${outcome.status}`);
  return outcome.scratchpad;
}

async function scratchpadEvents(projectId: string) {
  const rows = await testDb.db
    .select({ type: event.type, payload: event.payload })
    .from(event)
    .where(and(eq(event.projectId, projectId), like(event.type, "scratchpad.%")))
    .orderBy(event.seq);
  return rows;
}

describeDb("scratchpads", () => {
  it("gives every Project the built-ins under stable ids with zero setup", async () => {
    const { project } = await setup();
    const listed = await listScratchpads(testDb.db, {
      projectId: project.id,
      state: "open",
      limit: 50,
    });
    expect(listed.items.map((pad) => [pad.key, pad.kind, pad.revision])).toEqual([
      ["active-threads", "active_threads", 0],
      ["project-plan", "project_plan", 0],
      ["issues-backlog", "issues_backlog", 0],
    ]);
    const id = builtInScratchpadId(project.id, "project-plan");
    expect(builtInScratchpadId(project.id, "project-plan")).toBe(id);
    expect(listed.items[1]?.id).toBe(id);
    expect((await getScratchpad(testDb.db, project.id, id))?.scratchpad.key).toBe("project-plan");
    expect((await getScratchpad(testDb.db, project.id, id.toUpperCase()))?.scratchpad.key).toBe(
      "project-plan",
    );
    const other = await setup();
    expect(builtInScratchpadId(other.project.id, "project-plan")).not.toBe(id);
    expect(await getScratchpad(testDb.db, other.project.id, id)).toBeUndefined();
  });

  it("keeps the same keys apart across Projects and refuses foreign ids and links", async () => {
    const a = await setup();
    const b = await setup();
    const padA = await newPad(a.writer, "release", { body: "A only" });
    const padB = await newPad(b.writer, "release", { body: "B only" });
    expect(padA.id).not.toBe(padB.id);
    await pinScratchpad(testDb.db, { ...a.writer, ref: "release", pinned: true });
    expect((await getScratchpad(testDb.db, a.project.id, "release"))?.scratchpad).toMatchObject({
      body: "A only",
      pinnedPosition: 1,
    });
    expect((await getScratchpad(testDb.db, b.project.id, "release"))?.scratchpad).toMatchObject({
      body: "B only",
      pinnedPosition: null,
    });

    expect(await getScratchpad(testDb.db, b.project.id, padA.id)).toBeUndefined();
    expect(
      await updateScratchpad(testDb.db, {
        ...b.writer,
        ref: padA.id,
        expectedRevision: 1,
        body: "x",
      }),
    ).toEqual({ status: "scratchpad_not_found" });
    expect(
      await appendScratchpadNote(testDb.db, {
        ...b.writer,
        ref: padA.id,
        noteId: randomUUID(),
        text: "x",
      }),
    ).toEqual({ status: "scratchpad_not_found" });
    expect(
      await listScratchpadNotes(testDb.db, { projectId: b.project.id, ref: padA.id, limit: 10 }),
    ).toBeUndefined();

    const foreignPlan = await createPlan(testDb.db, { ...b.writer, id: randomUUID(), title: "B" });
    if (foreignPlan.status !== "created") throw new Error("setup");
    const foreignSession = await insertSession(testDb.db, b.project.id, b.principal);
    for (const link of [
      { kind: "plan", planRef: foreignPlan.plan.plan.id },
      { kind: "plan", planRef: "PLAN-1" },
      { kind: "session", sessionId: foreignSession.id },
    ] as const) {
      expect(
        await updateScratchpad(testDb.db, {
          ...a.writer,
          ref: "release",
          expectedRevision: 1,
          links: [link],
        }),
      ).toMatchObject({ status: "link_not_found" });
    }
    expect((await scratchpadEvents(a.project.id)).map((row) => row.type)).toEqual([
      "scratchpad.created",
      "scratchpad.pin_changed",
    ]);

    const reusedId = await createScratchpad(testDb.db, {
      ...b.writer,
      id: padA.id,
      key: "other",
      title: "Other",
    });
    expect(reusedId).toEqual({ status: "id_not_found" });
  });

  it("refuses writers outside the Project without writing", async () => {
    const { project, writer } = await setup();
    await newPad(writer, "notes");
    const outsider = await insertUser(testDb.db);
    const principal: Principal = { kind: "user", userId: outsider.id };
    await expect(
      updateScratchpad(testDb.db, {
        projectId: project.id,
        principal,
        ref: "notes",
        expectedRevision: 1,
        body: "taken",
      }),
    ).rejects.toThrow(ProjectAccessLostError);
    expect((await getScratchpad(testDb.db, project.id, "notes"))?.scratchpad.body).toBe("");
    expect((await scratchpadEvents(project.id)).map((row) => row.type)).toEqual([
      "scratchpad.created",
    ]);
  });

  it("replays a repeated create, conflicts on a changed one and never reuses a key", async () => {
    const { project, writer } = await setup();
    const id = randomUUID();
    const input = { ...writer, id, key: "release", title: "Release", body: "Body" };
    expect(await createScratchpad(testDb.db, input)).toMatchObject({ status: "created" });
    expect(await createScratchpad(testDb.db, input)).toMatchObject({
      status: "replay",
      scratchpad: { id, revision: 1 },
    });
    expect(await createScratchpad(testDb.db, { ...input, body: "Other" })).toEqual({
      status: "conflict",
    });
    expect(await createScratchpad(testDb.db, { ...input, id: randomUUID() })).toEqual({
      status: "key_taken",
      key: "release",
    });
    expect(
      await createScratchpad(testDb.db, { ...input, id: randomUUID(), key: "project-plan" }),
    ).toEqual({ status: "key_taken", key: "project-plan" });
    expect(
      await archiveScratchpad(testDb.db, { ...writer, ref: id, expectedRevision: 1 }),
    ).toMatchObject({ status: "ok", changed: true });
    expect(await createScratchpad(testDb.db, { ...input, id: randomUUID() })).toEqual({
      status: "key_taken",
      key: "release",
    });
    expect((await scratchpadEvents(project.id)).map((row) => row.type)).toEqual([
      "scratchpad.created",
      "scratchpad.archived",
    ]);
  });

  it("requires the current revision, records history and renames without changing the id", async () => {
    const { project, writer } = await setup();
    const pad = await newPad(writer, "release");
    const renamed = await updateScratchpad(testDb.db, {
      ...writer,
      ref: pad.id,
      expectedRevision: 1,
      title: "Release train",
      body: "Ship Friday",
    });
    expect(renamed).toMatchObject({
      status: "ok",
      changed: true,
      scratchpad: { id: pad.id, key: "release", title: "Release train", revision: 2 },
    });
    expect(
      await updateScratchpad(testDb.db, {
        ...writer,
        ref: "release",
        expectedRevision: 1,
        body: "x",
      }),
    ).toEqual({ status: "stale_revision", key: "release", current: 2, expected: 1 });
    expect(
      await updateScratchpad(testDb.db, {
        ...writer,
        ref: "release",
        expectedRevision: 2,
        body: "Ship Friday",
      }),
    ).toMatchObject({ status: "ok", changed: false, scratchpad: { revision: 2 } });
    const history = await listScratchpadRevisions(testDb.db, {
      projectId: project.id,
      ref: pad.id,
      limit: 10,
    });
    expect(history?.items.map((row) => [row.revision, row.change, row.title, row.body])).toEqual([
      [2, "edited", "Release train", "Ship Friday"],
      [1, "created", "release", ""],
    ]);
    expect((await scratchpadEvents(project.id)).map((row) => [row.type, row.payload])).toEqual([
      ["scratchpad.created", expect.anything()],
      [
        "scratchpad.updated",
        { scratchpadId: pad.id, key: "release", revision: 2, fields: ["title", "body"] },
      ],
    ]);
  });

  it("lets exactly one of two racing edits win and writes no Event for the loser", async () => {
    const { project, writer } = await setup();
    const pad = await newPad(writer, "race");
    const [db1, db2] = dbs;
    if (!db1 || !db2) throw new Error("setup");
    const results = await Promise.all(
      [db1, db2].map((db, index) =>
        updateScratchpad(db, {
          ...writer,
          ref: pad.id,
          expectedRevision: 1,
          body: `edit ${index}`,
        }),
      ),
    );
    expect(results.map((result) => result.status).sort()).toEqual(["ok", "stale_revision"]);
    const winner = results.find((result) => result.status === "ok");
    expect((await getScratchpad(testDb.db, project.id, pad.id))?.scratchpad).toMatchObject({
      revision: 2,
      body: winner?.status === "ok" ? winner.scratchpad.body : "",
    });
    expect(
      (await scratchpadEvents(project.id)).filter((row) => row.type === "scratchpad.updated"),
    ).toHaveLength(1);
  });

  it("keeps every concurrent note and records a retried note once", async () => {
    const { project, writer } = await setup();
    const pad = await newPad(writer, "log");
    const retried = randomUUID();
    const appends = dbs.flatMap((db, index) => [
      appendScratchpadNote(db, { ...writer, ref: pad.id, noteId: randomUUID(), text: `n${index}` }),
      appendScratchpadNote(db, { ...writer, ref: pad.id, noteId: retried, text: "retried" }),
    ]);
    const results = await Promise.all(appends);
    expect(results.filter((result) => result.status === "created")).toHaveLength(dbs.length + 1);
    expect(results.filter((result) => result.status === "replay")).toHaveLength(dbs.length - 1);
    const notes = await listScratchpadNotes(testDb.db, {
      projectId: project.id,
      ref: "log",
      limit: 50,
    });
    expect(notes?.items).toHaveLength(dbs.length + 1);
    expect(notes?.items.filter((note) => note.id === retried)).toHaveLength(1);
    const seqs = notes?.items.map((note) => BigInt(note.seq)) ?? [];
    expect([...seqs].sort((x, y) => (x > y ? -1 : 1))).toEqual(seqs);
    expect(
      (await scratchpadEvents(project.id)).filter((row) => row.type === "scratchpad.note_appended"),
    ).toHaveLength(dbs.length + 1);
    expect(
      await appendScratchpadNote(testDb.db, {
        ...writer,
        ref: pad.id,
        noteId: retried,
        text: "changed",
      }),
    ).toEqual({ status: "conflict" });
  });

  it("keeps archived history readable and refuses further writes", async () => {
    const { project, writer } = await setup();
    const pad = await newPad(writer, "old");
    await appendScratchpadNote(testDb.db, {
      ...writer,
      ref: pad.id,
      noteId: randomUUID(),
      text: "kept",
    });
    await pinScratchpad(testDb.db, { ...writer, ref: pad.id, pinned: true });
    expect(
      await archiveScratchpad(testDb.db, { ...writer, ref: pad.id, expectedRevision: 2 }),
    ).toEqual({ status: "stale_revision", key: "old", current: 1, expected: 2 });
    const archived = await archiveScratchpad(testDb.db, {
      ...writer,
      ref: pad.id,
      expectedRevision: 1,
    });
    expect(archived).toMatchObject({
      status: "ok",
      changed: true,
      scratchpad: { revision: 2, pinnedPosition: null },
    });
    expect(
      await archiveScratchpad(testDb.db, { ...writer, ref: pad.id, expectedRevision: 2 }),
    ).toMatchObject({ status: "ok", changed: false });
    expect(
      await updateScratchpad(testDb.db, { ...writer, ref: pad.id, expectedRevision: 2, body: "x" }),
    ).toEqual({ status: "archived", key: "old" });
    expect(
      await appendScratchpadNote(testDb.db, {
        ...writer,
        ref: pad.id,
        noteId: randomUUID(),
        text: "late",
      }),
    ).toEqual({ status: "archived", key: "old" });
    expect(await pinScratchpad(testDb.db, { ...writer, ref: pad.id, pinned: true })).toEqual({
      status: "archived",
      key: "old",
    });

    expect(
      (await getScratchpad(testDb.db, project.id, "old"))?.scratchpad.archivedAt,
    ).not.toBeNull();
    const notes = await listScratchpadNotes(testDb.db, {
      projectId: project.id,
      ref: "old",
      limit: 5,
    });
    expect(notes?.items.map((note) => note.text)).toEqual(["kept"]);
    const history = await listScratchpadRevisions(testDb.db, {
      projectId: project.id,
      ref: "old",
      limit: 5,
    });
    expect(history?.items.map((row) => row.change)).toEqual(["archived", "created"]);
    const open = await listScratchpads(testDb.db, {
      projectId: project.id,
      state: "open",
      limit: 50,
    });
    expect(open.items.map((item) => item.key)).not.toContain("old");
    const closed = await listScratchpads(testDb.db, {
      projectId: project.id,
      state: "archived",
      limit: 50,
    });
    expect(closed.items.map((item) => item.key)).toEqual(["old"]);
  });

  it("keeps built-ins read-only except the Project plan body, links and notes", async () => {
    const { project, writer } = await setup();
    for (const id of [
      builtInScratchpadId(project.id, "project-plan"),
      builtInScratchpadId(randomUUID(), "project-plan"),
    ]) {
      expect(
        await createScratchpad(testDb.db, { ...writer, id, key: "squatter", title: "Squatter" }),
      ).toEqual({ status: "invalid", message: BUILT_IN_ID_RESERVED_MESSAGE });
    }
    for (const ref of ["active-threads", "issues-backlog"]) {
      expect(
        await updateScratchpad(testDb.db, { ...writer, ref, expectedRevision: 0, body: "x" }),
      ).toEqual({ status: "read_only", key: ref });
      expect(
        await appendScratchpadNote(testDb.db, { ...writer, ref, noteId: randomUUID(), text: "x" }),
      ).toEqual({ status: "read_only", key: ref });
    }
    for (const ref of ["active-threads", "project-plan", "issues-backlog"]) {
      expect(await pinScratchpad(testDb.db, { ...writer, ref, pinned: true })).toEqual({
        status: "read_only",
        key: ref,
      });
      expect(await archiveScratchpad(testDb.db, { ...writer, ref, expectedRevision: 0 })).toEqual({
        status: "read_only",
        key: ref,
      });
    }
    expect(
      await updateScratchpad(testDb.db, {
        ...writer,
        ref: "project-plan",
        expectedRevision: 0,
        title: "Mine",
      }),
    ).toMatchObject({ status: "invalid" });
    const id = builtInScratchpadId(project.id, "project-plan");
    expect(
      await updateScratchpad(testDb.db, {
        ...writer,
        ref: id,
        expectedRevision: 0,
        body: "## Goals\n\nShip scratchpads.",
      }),
    ).toMatchObject({
      status: "ok",
      changed: true,
      scratchpad: { id, key: "project-plan", revision: 1 },
    });
    expect(
      await updateScratchpad(testDb.db, {
        ...writer,
        ref: "project-plan",
        expectedRevision: 0,
        body: "stale",
      }),
    ).toMatchObject({ status: "stale_revision", current: 1 });
    expect(
      await appendScratchpadNote(testDb.db, {
        ...writer,
        ref: "project-plan",
        noteId: randomUUID(),
        text: "Prioritise the briefing.",
      }),
    ).toMatchObject({ status: "created" });
    expect((await getScratchpad(testDb.db, project.id, "project-plan"))?.scratchpad).toMatchObject({
      id,
      body: "## Goals\n\nShip scratchpads.",
      revision: 1,
    });
  });

  it("pins in a dense order, moves a pin and caps the pinned set", async () => {
    const { project, writer } = await setup();
    for (const key of ["a", "b", "c"]) {
      await newPad(writer, key);
      await pinScratchpad(testDb.db, { ...writer, ref: key, pinned: true });
    }
    expect(
      await pinScratchpad(testDb.db, { ...writer, ref: "c", pinned: true, position: 1 }),
    ).toMatchObject({ status: "ok", changed: true, scratchpad: { pinnedPosition: 1 } });
    expect(await pinScratchpad(testDb.db, { ...writer, ref: "a", pinned: false })).toMatchObject({
      status: "ok",
      changed: true,
      scratchpad: { pinnedPosition: null },
    });
    expect(await pinScratchpad(testDb.db, { ...writer, ref: "a", pinned: false })).toMatchObject({
      status: "ok",
      changed: false,
    });
    const open = await listScratchpads(testDb.db, {
      projectId: project.id,
      state: "open",
      limit: 50,
    });
    expect(open.items.map((pad) => [pad.key, pad.pinnedPosition])).toEqual([
      ["active-threads", null],
      ["project-plan", null],
      ["issues-backlog", null],
      ["c", 1],
      ["b", 2],
      ["a", null],
    ]);
    const firstPage = await listScratchpads(testDb.db, {
      projectId: project.id,
      state: "open",
      limit: 4,
    });
    const last = firstPage.items.at(-1);
    if (!last) throw new Error("setup");
    const secondPage = await listScratchpads(testDb.db, {
      projectId: project.id,
      state: "open",
      limit: 4,
      afterOpen: scratchpadSortKey(last),
    });
    expect([...firstPage.items, ...secondPage.items].map((pad) => pad.key)).toEqual(
      open.items.map((pad) => pad.key),
    );
    expect([firstPage.hasMore, secondPage.hasMore]).toEqual([true, false]);

    for (let index = 0; index < MAX_PINNED_SCRATCHPADS - 2; index += 1) {
      await newPad(writer, `extra-${index}`);
      expect(
        await pinScratchpad(testDb.db, { ...writer, ref: `extra-${index}`, pinned: true }),
      ).toMatchObject({ status: "ok" });
    }
    expect(await pinScratchpad(testDb.db, { ...writer, ref: "a", pinned: true })).toMatchObject({
      status: "limit",
    });
  });

  it("briefs the Project plan, live work and pinned pads in one read", async () => {
    const { project, principal, writer } = await setup();
    const created = await createPlan(testDb.db, {
      ...writer,
      id: randomUUID(),
      title: "Scratchpads",
      status: "active",
    });
    if (created.status !== "created") throw new Error("setup");
    const { plan } = created.plan;
    const blocked = await insertTask(testDb.db, project.id, plan.id, principal, {
      status: "blocked",
      blockReason: "Waiting on review",
      blockedAt: new Date(),
    });
    await recordPlanDecision(testDb.db, {
      ...writer,
      ref: plan.id,
      eventId: randomUUID(),
      text: "Group threads by Session.",
    });
    const key = await insertProjectKey(testDb.db, project.id);
    const live = await insertSession(testDb.db, project.id, key, { intent: "Write tests" });
    const pad = await createScratchpad(testDb.db, {
      projectId: project.id,
      principal: key,
      sessionId: live.id,
      id: randomUUID(),
      key: "release",
      title: "Release",
      pinned: true,
      links: [
        { kind: "plan", planRef: plan.id },
        { kind: "task", taskId: blocked.id },
        { kind: "session", sessionId: live.id },
        { kind: "url", url: "https://github.com/CuriouslyCory/hive-mind/issues/57" },
      ],
    });
    expect(pad).toMatchObject({
      status: "created",
      scratchpad: {
        createdBy: key,
        updatedSessionId: live.id,
        links: [
          { kind: "plan", planId: plan.id, planKey: `PLAN-${plan.number}` },
          { kind: "task", taskId: blocked.id, planId: plan.id },
          { kind: "session", sessionId: live.id },
          { kind: "url", url: "https://github.com/CuriouslyCory/hive-mind/issues/57" },
        ],
      },
    });

    const briefing = await getProjectBriefing(testDb.db, project.id);
    expect(briefing.projectPlan.view.plans.items.map((item) => item.plan.id)).toEqual([plan.id]);
    expect(briefing.projectPlan.view.blockers.items.map((item) => item.task.id)).toEqual([
      blocked.id,
    ]);
    expect(briefing.projectPlan.view.decisions.items.map((item) => item.event.payload)).toEqual([
      { text: "Group threads by Session." },
    ]);
    expect(
      briefing.activeThreads.view.threads.items.flatMap((thread) =>
        thread.sessions.map((view) => view.session.id),
      ),
    ).toEqual([live.id]);
    expect(briefing.pinned.items.map((item) => item.key)).toEqual(["release"]);
    expect(briefing.issuesBacklog.view).toMatchObject({
      kind: "issues_backlog",
      available: true,
      revision: 0,
      phases: [],
    });
  });
});
