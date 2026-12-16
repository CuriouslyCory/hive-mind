import { randomUUID } from "node:crypto";
import { ProjectAccessLostError, withAuthorizedCoordinationLock } from "@hivemind/db";
import { account, projectAccess } from "@hivemind/db/schema";
import { describeDb } from "@hivemind/db/testing";
import { symmetricEncrypt } from "better-auth/crypto";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { loadHomeDashboard } from "../src/server/dashboard/home";
import { DEFAULT_HOME_PARAMS } from "../src/server/dashboard/home-params";
import {
  listCollaborators,
  ownerSettings,
  refreshProjectAccess,
  saveAccess,
} from "../src/server/dashboard/project-access";
import { loadProjectList, loadProjectOverview } from "../src/server/dashboard/queries";
import { githubRepository } from "../src/server/github-collaborators";
import { type ApiHarness, createApiHarness, type SignedInUser } from "./support/api";

let api: ApiHarness;
vi.mock("../src/server/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/server/auth")>()),
  get auth() {
    return api.auth;
  },
}));

describe("GitHub repository URLs", () => {
  it.each(["https://github.com/o/r.git", "git@github.com:o/r", "ssh://git@github.com/o/r.git/"])(
    "reads %s",
    (url) => {
      expect(githubRepository(url)).toBe("o/r");
    },
  );
  it.each([
    "https://github.com.example/o/r",
    "https://github.com/o/..",
    "https://github.com/o/r/issues",
    "https://github.com/o/r?x",
  ])("rejects %s", (url) => {
    expect(githubRepository(url)).toBeNull();
  });
});

describeDb("Project sharing", () => {
  let owner: SignedInUser;
  let alice: SignedInUser;
  let bob: SignedInUser;
  const db = () => api.testDb.db;
  const repoUrl = "git@github.com:org/app.git";
  const aliceGithub = { id: 42, login: "alice" };
  const bobGithub = { id: 43, login: "bob" };
  beforeAll(async () => {
    api = await createApiHarness();
    owner = await api.signUp();
    alice = await api.signUp();
    bob = await api.signUp();
    await api.addMember(owner.organizationId, bob.id, "member");
    const { secret } = await api.auth.$context;
    await db()
      .insert(account)
      .values([
        {
          userId: owner.id,
          providerId: "github",
          accountId: "1",
          accessToken: await symmetricEncrypt({ key: secret, data: "test-github-token" }),
        },
        { userId: alice.id, providerId: "github", accountId: "42" },
        { userId: bob.id, providerId: "github", accountId: "43" },
      ]);
  });
  afterEach(() => vi.restoreAllMocks());
  afterAll(async () => {
    await api?.drop();
  });
  async function create() {
    const body = {
      organizationId: owner.organizationId,
      slug: randomUUID(),
      name: "Repo",
      repoUrl,
    };
    const response = await api.request("/projects", { token: owner.token, body });
    const { project } = await response.json();
    return { projectId: project.id as string, body };
  }
  function github() {
    const source = { admin: true, id: 123, people: [aliceGithub, bobGithub] };
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      expect(init?.headers).toMatchObject({ Authorization: "Bearer test-github-token" });
      if (String(url) === "https://api.github.com/repos/org/app")
        return Response.json({ id: source.id, permissions: { admin: source.admin } });
      expect(String(url)).toBe(
        "https://api.github.com/repos/org/app/collaborators?affiliation=all&per_page=100&page=1",
      );
      return Response.json(source.people);
    });
    return { source, spy };
  }
  async function read(projectId: string, token: string) {
    return (await api.request(`/projects/${projectId}`, { token })).status;
  }
  it("allows all collaborators, then only selected accounts, across the dashboard, API and writes", async () => {
    const { projectId, body } = await create();
    const key = await api.createKey(owner, projectId);
    const { spy } = github();
    const all = { projectId, mode: "all", revision: null, selectedIds: [] };
    expect(await read(projectId, alice.token)).toBe(404);
    expect(await read(projectId, bob.token)).toBe(200);
    expect(await saveAccess(db(), bob.id, all)).toMatchObject({ ok: false });
    expect(await listCollaborators(db(), bob.id, projectId)).toMatchObject({ ok: false });
    expect(spy).not.toHaveBeenCalled();
    expect(await saveAccess(db(), owner.id, all)).toMatchObject({ ok: true });
    expect(await read(projectId, alice.token)).toBe(200);
    expect(await read(projectId, bob.token)).toBe(200);
    expect(await saveAccess(db(), owner.id, all)).toMatchObject({ ok: false });
    const settings = await ownerSettings(db(), owner.id, projectId);
    const selected = { ...all, mode: "selected", revision: settings?.revision };
    expect(await saveAccess(db(), owner.id, { ...selected, selectedIds: ["99"] })).toMatchObject({
      ok: false,
    });
    expect(await saveAccess(db(), owner.id, { ...selected, selectedIds: ["42"] })).toMatchObject({
      ok: true,
    });
    expect(await read(projectId, owner.token)).toBe(200);
    expect(await read(projectId, key.secret)).toBe(200);
    expect(await read(projectId, bob.token)).toBe(404);
    expect((await api.request("/projects", { token: bob.token, body })).status).toBe(404);
    expect((await api.request(`/projects/${projectId}/keys`, { token: bob.token })).status).toBe(
      404,
    );
    for (const user of [alice, bob]) {
      const allowed = user === alice;
      const home = await loadHomeDashboard(db(), user, DEFAULT_HOME_PARAMS);
      const list = await loadProjectList(db(), user.id, undefined);
      const page = await loadProjectOverview(db(), user.id, projectId);
      const response = await api.request("/projects", { token: user.token });
      const { items } = await response.json();
      for (const projects of [home.projects.items, list.data.items, items]) {
        expect(projects.some((item: { id: string }) => item.id === projectId)).toBe(allowed);
      }
      expect(Boolean(page.data)).toBe(allowed);
      expect(page.data?.access ?? null).toBeNull();
      const write = await api.request(`/projects/${projectId}/plans`, {
        token: user.token,
        body: { planId: randomUUID(), title: "Plan", status: "active" },
      });
      expect(write.status).toBe(allowed ? 200 : 404);
    }
    await expect(
      withAuthorizedCoordinationLock(
        db(),
        { projectId, principal: { kind: "user", userId: bob.id } },
        async () => {},
      ),
    ).rejects.toBeInstanceOf(ProjectAccessLostError);
  });

  it("revokes removed accounts, ignores reused logins and expires unverifiable grants", async () => {
    const { projectId } = await create();
    const { source } = github();
    const input = { projectId, revision: null, mode: "selected", selectedIds: ["42"] };
    source.admin = false;
    expect(await saveAccess(db(), owner.id, input)).toMatchObject({ ok: false });
    source.admin = true;
    expect(await saveAccess(db(), owner.id, input)).toMatchObject({ ok: true });
    async function sync() {
      await db()
        .update(projectAccess)
        .set({ checkedAt: new Date(0) })
        .where(eq(projectAccess.projectId, projectId));
      await refreshProjectAccess(db());
    }
    source.people = [{ id: 43, login: "alice" }];
    await sync();
    expect(await read(projectId, alice.token)).toBe(404);
    expect(await read(projectId, bob.token)).toBe(404);
    expect((await ownerSettings(db(), owner.id, projectId))?.inactiveIds).toEqual(["42"]);
    source.people = [{ id: 42, login: "renamed" }];
    await sync();
    expect(await read(projectId, alice.token)).toBe(200);
    expect((await ownerSettings(db(), owner.id, projectId))?.selected).toEqual([
      { id: "42", login: "renamed" },
    ]);
    await db()
      .update(projectAccess)
      .set({ expiresAt: new Date(0) })
      .where(eq(projectAccess.projectId, projectId));
    source.id = 124;
    await sync();
    expect(await read(projectId, alice.token)).toBe(404);
    expect(await read(projectId, owner.token)).toBe(200);
  });

  it("requires a complete collaborator list and fetches later pages only from GitHub", async () => {
    const { projectId } = await create();
    const { spy } = github();
    const input = { projectId, revision: null, mode: "selected", selectedIds: ["43"] };
    for (const success of [false, true]) {
      spy
        .mockResolvedValueOnce(Response.json({ id: 123, permissions: { admin: true } }))
        .mockResolvedValueOnce(
          Response.json([aliceGithub], {
            headers: { link: '<https://example.com/other>; rel="next"' },
          }),
        )
        .mockResolvedValueOnce(
          success ? Response.json([bobGithub]) : new Response(null, { status: 503 }),
        );
      expect((await saveAccess(db(), owner.id, input)).ok).toBe(success);
      expect(spy.mock.calls.at(-1)?.[0]).toBe(
        "https://api.github.com/repos/org/app/collaborators?affiliation=all&per_page=100&page=2",
      );
    }
  });

  it("discards a delayed collaborator refresh after the owner narrows access", async () => {
    const { projectId } = await create();
    const { spy } = github();
    const all = { projectId, revision: null, mode: "all", selectedIds: [] };
    expect((await saveAccess(db(), owner.id, all)).ok).toBe(true);
    const revision = (await ownerSettings(db(), owner.id, projectId))?.revision;
    await db()
      .update(projectAccess)
      .set({ checkedAt: new Date(0) })
      .where(eq(projectAccess.projectId, projectId));
    spy.mockImplementationOnce(async () => {
      await saveAccess(db(), owner.id, { ...all, revision, mode: "selected" });
      return Response.json({ id: 123, permissions: { admin: true } });
    });
    await refreshProjectAccess(db());
    expect((await ownerSettings(db(), owner.id, projectId))?.mode).toBe("selected");
    expect(await read(projectId, alice.token)).toBe(404);
    expect(await read(projectId, bob.token)).toBe(404);
  });
});
