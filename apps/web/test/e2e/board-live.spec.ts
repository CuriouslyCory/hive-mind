import { randomUUID } from "node:crypto";
import { expect, type Page, test } from "@playwright/test";
import type { TestHelpers } from "better-auth/plugins";
import pg from "pg";
import { e2eDatabaseUrl } from "./e2e-env";
import {
  addMember,
  coordinationApi,
  expectInert,
  expectLive,
  expectNotReloaded,
  HOSTILE,
  LIVE,
  openLive,
  personalOrganizationId,
  removeMember,
  signedInPage,
  testUsers,
  watchDialogs,
} from "./support";

const TIME_REFRESH = { timeout: 90_000 };

let pool: pg.Pool;
let users: TestHelpers;

test.beforeAll(async () => {
  pool = new pg.Pool({ connectionString: e2eDatabaseUrl(), max: 2 });
  users = await testUsers(pool);
});

test.afterAll(async () => {
  await pool?.end();
});

type Browser = Parameters<typeof signedInPage>[0];

async function sharedProject(browser: Browser) {
  const owner = await signedInPage(browser, users);
  const teammate = await signedInPage(browser, users);
  const api = await coordinationApi(users, owner.user.id);
  const organizationId = await personalOrganizationId(pool, owner.user.id);
  await addMember(pool, organizationId, teammate.user.id);
  const project = await api.createProject(organizationId, `Board ${randomUUID().slice(0, 6)}`);
  const apply = async (change: unknown) => {
    const { view } = await api.call<{ view: { revision: number } }>(
      "GET",
      `/projects/${project.id}/scratchpads/issues-backlog`,
    );
    return api.call("POST", `/projects/${project.id}/backlog`, {
      expectedRevision: view.revision,
      change,
    });
  };
  await apply({ op: "phase", key: "now", title: "Now" });
  await apply({
    op: "importIssue",
    key: "launch",
    phase: "now",
    title: "Launch",
    rationale: "Release blocker",
    source: {
      repository: "example/app",
      number: 42,
      state: "open",
      checkedAt: new Date().toISOString(),
    },
  });
  const { view } = await api.call<{
    view: { phases: { entries: { steps: { key: string; taskId: string }[] }[] }[] };
  }>("GET", `/projects/${project.id}/scratchpads/issues-backlog`);
  const planTask = view.phases[0]?.entries[0]?.steps.find((step) => step.key === "plan")
    ?.taskId as string;
  return { owner, teammate, api, organizationId, project, apply, planTask };
}

function step(page: Page, ref: string) {
  return page.locator(`[data-testid="backlog-step"][data-step="${ref}"]`);
}

test("two browsers and the API converge on claims, progress, notes, approval, expiry and handoff", async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const { owner, teammate, api, organizationId, project, apply, planTask } =
    await sharedProject(browser);
  const ownerPage = owner.page;
  const teammatePage = teammate.page;
  const sessionId = await api.startSession(project.id, {
    agent: "planner-agent",
    intent: "Plan the launch",
    gitBranch: "feat/launch",
  });

  await openLive(ownerPage, `/projects/${project.id}/threads`);
  await openLive(teammatePage, `/projects/${project.id}/backlog`);
  const thread = ownerPage.locator(`[data-testid="thread"][data-session-id="${sessionId}"]`);
  await expect(thread).toHaveAttribute("data-thread-state", "live");
  await expect(teammatePage.getByTestId("recommendation").first()).toContainText("launch/plan");

  await test.step("claim", async () => {
    await api.claim(project.id, planTask, sessionId);
    await api.attach(project.id, sessionId, "PLAN-1", planTask);
    await expect(thread).toContainText("PLAN-1 Task 1", LIVE);
    await expect(thread).toContainText("example/app#42", LIVE);
    await expect(step(teammatePage, "launch/plan")).toContainText("planner-agent", LIVE);
  });

  await test.step("progress", async () => {
    await api.startTask(project.id, planTask, sessionId);
    await expect(step(teammatePage, "launch/plan")).toContainText("In progress", LIVE);
  });

  await test.step("release", async () => {
    await api.call("POST", `/projects/${project.id}/tasks/${planTask}/release`, { sessionId });
    await expect(step(teammatePage, "launch/plan")).not.toContainText("Holder", LIVE);
    await expect(thread).not.toContainText("lease ends", LIVE);
  });

  await test.step("a concurrent overview edit conflicts and recovers", async () => {
    await openLive(ownerPage, `/projects/${project.id}/plan`);
    await openLive(teammatePage, `/projects/${project.id}/plan`);
    await ownerPage.getByRole("button", { name: "Edit overview" }).click();
    await teammatePage.getByRole("button", { name: "Edit overview" }).click();
    await ownerPage.getByLabel("Body (markdown)").fill("Owner goals");
    await teammatePage.getByLabel("Body (markdown)").fill("Teammate goals");
    await ownerPage.getByRole("button", { name: "Save", exact: true }).click();
    await expect(ownerPage.getByTestId("pad-body")).toContainText("Owner goals", LIVE);
    await expect(teammatePage.getByText("Revision 1 arrived while you edit.")).toBeVisible(LIVE);
    await teammatePage.getByRole("button", { name: "Save", exact: true }).click();
    const conflict = teammatePage.getByTestId("edit-conflict");
    await expect(conflict).toContainText("Owner goals");
    await expect(teammatePage.getByLabel("Body (markdown)")).toHaveValue("Teammate goals");
    await teammatePage.getByRole("button", { name: "Save my draft over revision 1" }).click();
    await expect(ownerPage.getByTestId("pad-body")).toContainText("Teammate goals", LIVE);
    await expect(ownerPage.getByTestId("pad-revision")).toContainText("Revision 2", LIVE);
    await expectNotReloaded(ownerPage);
  });

  await test.step("notes from both browsers and the API are all kept", async () => {
    await ownerPage.getByLabel("Add a note (markdown)").fill("Owner note");
    await ownerPage.getByRole("button", { name: "Add note" }).click();
    await api.call("POST", `/projects/${project.id}/scratchpads/project-plan/notes`, {
      noteId: randomUUID(),
      text: "Agent note",
    });
    await expect(teammatePage.getByTestId("pad-note")).toHaveCount(2, LIVE);
    await expect(teammatePage.getByTestId("pad-notes")).toContainText("Owner note");
    await expect(teammatePage.getByTestId("pad-notes")).toContainText("Agent note");
  });

  await test.step("approval reaches the other browser", async () => {
    await api.claim(project.id, planTask, sessionId);
    await api.startTask(project.id, planTask, sessionId);
    await apply({
      op: "evidence",
      key: "launch",
      stepKey: "plan",
      url: "https://example.com/proposal",
    });
    await api.call("POST", `/projects/${project.id}/tasks/${planTask}/done`, { sessionId });
    await openLive(ownerPage, `/projects/${project.id}/backlog`);
    await openLive(teammatePage, `/projects/${project.id}/backlog`);
    const gate = step(teammatePage, "launch/implement").getByTestId("step-gate");
    await gate.getByLabel("Evidence link").fill("https://example.com/approved");
    await gate.getByRole("button", { name: "Record decision" }).click();
    await expect(step(ownerPage, "launch/implement").getByTestId("gate-resolution")).toContainText(
      `Resolved by ${teammate.user.name}`,
      LIVE,
    );
  });

  await test.step("a lapsed claim and stale Session show without a new Event", async () => {
    await openLive(ownerPage, `/projects/${project.id}/threads`);
    const implementTask = (
      await api.call<{
        view: { phases: { entries: { steps: { key: string; taskId: string }[] }[] }[] };
      }>("GET", `/projects/${project.id}/scratchpads/issues-backlog`)
    ).view.phases[0]?.entries[0]?.steps.find((s) => s.key === "implement")?.taskId as string;
    await api.claim(project.id, implementTask, sessionId);
    await expect(thread).toContainText("lease ends", LIVE);
    await pool.query(
      "update agent_session set last_heartbeat_at = now() - interval '6 minutes' where id = $1",
      [sessionId],
    );
    await pool.query(
      "update task set lease_expires_at = now() - interval '1 minute' where id = $1",
      [implementTask],
    );
    await expect(thread).toHaveAttribute("data-thread-state", "stale", TIME_REFRESH);
    await expect(thread).toContainText("lapsed");
  });

  await test.step("handoff", async () => {
    await api.endSession(project.id, sessionId, "Proposal **linked**; implementation approved.");
    await expect(thread).toHaveCount(0, LIVE);
    await expect(ownerPage.getByTestId("handoff").first()).toContainText(
      "Proposal linked; implementation approved.",
      LIVE,
    );
  });

  await test.step("Back shows a refreshed page", async () => {
    await ownerPage.getByRole("link", { name: "Project plan" }).click();
    await expect(ownerPage.getByTestId("project-plan")).toBeVisible();
    await api.recordDecision(project.id, "PLAN-1", "Ship behind a flag");
    await ownerPage.goBack();
    await expect(ownerPage.getByTestId("active-threads")).toBeVisible();
    await expectLive(ownerPage);
    await ownerPage.getByRole("link", { name: "Project plan" }).click();
    await expect(ownerPage.getByTestId("project-plan")).toContainText("Ship behind a flag", LIVE);
  });

  await test.step("revoked access hides the Project", async () => {
    await removeMember(pool, organizationId, teammate.user.id);
    await apply({ op: "edit", key: "launch", rationale: "Still a blocker" });
    await expect(teammatePage.getByTestId("project-access-lost")).toBeVisible(LIVE);
    await expect(teammatePage.getByTestId("issues-backlog")).toHaveCount(0);
  });
});

test("scratchpads with the same key stay in their own Project and render untrusted text inertly", async ({
  browser,
}) => {
  const owner = await signedInPage(browser, users);
  const dialogs = watchDialogs(owner.page);
  const api = await coordinationApi(users, owner.user.id);
  const organizationId = await personalOrganizationId(pool, owner.user.id);
  const first = await api.createProject(organizationId, "First");
  const second = await api.createProject(organizationId, "Second");
  for (const [project, body] of [
    [first, `First body ${HOSTILE.markdown}`],
    [second, "Second body"],
  ] as const) {
    await api.call("POST", `/projects/${project.id}/scratchpads`, {
      scratchpadId: randomUUID(),
      key: "release",
      title: HOSTILE.label,
      body,
      pinned: true,
    });
  }

  await openLive(owner.page, `/projects/${first.id}/pads`);
  await owner.page.locator('[data-testid="pad-row"]:visible a').click();
  const body = owner.page.locator('[data-testid="pad-body"]:visible');
  await expect(body).toContainText("First body");
  await expect(body).not.toContainText("Second body");
  await expect(owner.page.locator('[data-testid="pad-detail"]:visible h1')).toHaveText(
    HOSTILE.label,
  );
  await expectInert(body);

  await openLive(owner.page, `/projects/${second.id}/pads/release`);
  await expect(owner.page.locator('[data-testid="pad-body"]:visible')).toContainText("Second body");
  await owner.page.getByRole("button", { name: "Edit scratchpad" }).click();
  await owner.page.getByLabel("Body (markdown)").fill("Second, edited");
  await owner.page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(owner.page.locator('[data-testid="pad-body"]:visible')).toContainText(
    "Second, edited",
    LIVE,
  );

  await openLive(owner.page, `/projects/${first.id}/pads/release`);
  await expect(owner.page.locator('[data-testid="pad-body"]:visible')).toContainText("First body");
  expect(dialogs).toEqual([]);

  await owner.page.goto(`/projects/${first.id}/pads/not-a-pad`);
  await expect(owner.page.locator(".app-message:visible h1")).toHaveText("Not found");
  await owner.page.goto(`/projects/${first.id}/pads/project-plan`);
  await expect(owner.page.locator(".app-message:visible h1")).toHaveText("Not found");
});

test("a save or note that gets no answer keeps the draft, retries once and starts a new note when edited", async ({
  browser,
}) => {
  const owner = await signedInPage(browser, users);
  const api = await coordinationApi(users, owner.user.id);
  const organizationId = await personalOrganizationId(pool, owner.user.id);
  const project = await api.createProject(organizationId, `Offline ${randomUUID().slice(0, 6)}`);
  await api.call("POST", `/projects/${project.id}/scratchpads`, {
    scratchpadId: randomUUID(),
    key: "drafts",
    title: "Drafts",
    body: "Saved body",
  });
  let drop: "none" | "request" | "response" = "request";
  await owner.page.route("**/*", async (route) => {
    const request = route.request();
    const mode = drop;
    if (request.method() !== "POST" || !request.headers()["next-action"] || mode === "none") {
      await route.fallback();
      return;
    }
    drop = "none";
    if (mode === "response") await route.fetch();
    await route.abort("connectionreset");
  });

  await openLive(owner.page, `/projects/${project.id}/pads/drafts`);
  await owner.page.getByRole("button", { name: "Edit scratchpad" }).click();
  await owner.page.getByLabel("Body (markdown)").fill("Unsaved draft");
  await owner.page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(owner.page.getByText("The server did not answer.")).toBeVisible();
  await expect(owner.page.getByLabel("Body (markdown)")).toHaveValue("Unsaved draft");
  await owner.page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(owner.page.locator('[data-testid="pad-body"]:visible')).toContainText(
    "Unsaved draft",
    LIVE,
  );

  const note = owner.page.getByLabel("Add a note (markdown)");
  const notes = owner.page.locator('[data-testid="pad-note"]:visible');
  const addNote = owner.page.getByRole("button", { name: "Add note" });

  drop = "response";
  await note.fill("Kept note");
  await addNote.click();
  await expect(owner.page.getByText("The server did not answer.")).toBeVisible();
  await expect(note).toHaveValue("Kept note");
  await addNote.click();
  await expect(owner.page.getByText("Note not added")).toHaveCount(0);
  await expect(notes).toHaveCount(1, LIVE);

  drop = "response";
  await note.fill("Second note");
  await addNote.click();
  await expect(owner.page.getByText("The server did not answer.")).toBeVisible();
  await note.fill("Second note, edited");
  await addNote.click();
  await expect(owner.page.getByText("Note not added")).toHaveCount(0);
  await expect(notes).toHaveCount(3, LIVE);
  await expect(owner.page.locator('[data-testid="pad-notes"]:visible')).toContainText(
    "Second note, edited",
  );
});
