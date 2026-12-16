import { randomUUID } from "node:crypto";
import { AxeBuilder } from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import pg from "pg";
import { e2eDatabaseUrl } from "./e2e-env";
import {
  coordinationApi,
  expectLive,
  personalOrganizationId,
  signedInPage,
  testUsers,
} from "./support";

async function audit(page: Page, path: string) {
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    await page.setViewportSize({ width: colorScheme === "light" ? 1280 : 320, height: 800 });
    await page.goto(path);
    await expect(page.getByRole("main")).toBeVisible();
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page).not.toHaveTitle("hive-mind");
    if (path.startsWith("/projects/")) await expectLive(page);
    await page.evaluate(() => document.fonts.ready.then(() => true));
    await expect(page.locator("main .app-loading")).toHaveCount(0);
    if (path.startsWith("/device"))
      await expect(page.getByLabel("Code from your terminal")).toBeVisible();
    if (path === "/sign-in")
      await expect(page.getByRole("button", { name: "Sign in with GitHub" })).toBeEnabled();
    const { violations } = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
      .analyze();
    const label = `${path} ${colorScheme}`;
    expect
      .soft(
        violations.map(({ id, nodes }) => [
          id,
          nodes.map((node) => [node.target, node.failureSummary]),
        ]),
        label,
      )
      .toEqual([]);
    expect
      .soft(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), label)
      .toBe(0);
    if (colorScheme === "dark") {
      await page.addStyleTag({
        content:
          "* { line-height: 1.5 !important; letter-spacing: .12em !important; word-spacing: .16em !important; } p { margin-bottom: 2em !important; }",
      });
      expect
        .soft(
          await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
          `${label} with custom text spacing`,
        )
        .toBe(0);
    }
  }
}

test("public pages meet automated WCAG checks", async ({ page }) => {
  test.setTimeout(90000);
  for (const path of ["/welcome", "/sign-in"]) await audit(page, path);
});

test("device login and signed-in pages meet automated WCAG checks", async ({ browser }) => {
  test.setTimeout(180000);
  const pool = new pg.Pool({ connectionString: e2eDatabaseUrl() });
  try {
    const users = await testUsers(pool);
    const { user, page, context } = await signedInPage(browser, users);
    await audit(page, "/");
    const api = await coordinationApi(users, user.id);
    const org = await personalOrganizationId(pool, user.id);
    const { id } = await api.createProject(org, "Accessibility test project");
    const sessionId = await api.startSession(id, {
      agent: "parser-agent",
      intent: "Check the parser",
    });
    const plan = await api.createPlan(id, {
      title: "Audit plan",
      body: "## Details\n\nA [link](https://example.org) and some `code`.\n\n- [x] Reviewed\n- [ ] Pending\n\n```\nA long line of code that scrolls inside the document on a narrow screen.\n```",
      sessionId,
    });
    await api.addTask(id, plan.key, "Check contrast", sessionId);
    const project = `/projects/${id}`;
    await api.call("POST", `${project}/adrs`, {
      adrId: randomUUID(),
      title: "First decision",
      slug: "first-decision",
    });
    for (const path of [
      "/device",
      "/device?user_code=invalid",
      "/",
      "/?q=unmatched",
      "/?view=plans",
      "/?view=sessions",
      project,
      `${project}/plans/${plan.key}`,
      `${project}/sessions/${sessionId}`,
      `${project}/adrs`,
      `${project}/adrs/1`,
    ]) {
      await audit(page, path);
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.emulateMedia({ forcedColors: "active", reducedMotion: "reduce" });
    await page.goto("/");
    const projects = page.getByRole("navigation", { name: "Projects" });
    await expect(projects.getByText("All Projects")).toHaveCSS("text-decoration-line", "underline");
    await expect(projects.getByText("Accessibility test project")).toHaveCSS(
      "text-decoration-line",
      "none",
    );
    await expect(page.getByRole("tab", { selected: true }).first()).toHaveCSS(
      "text-decoration-line",
      "underline",
    );
    const theme = page.getByRole("switch", { name: "Dark theme" });
    await expect(theme.locator(".hm-switch-thumb")).toHaveCSS("border-top-style", "solid");
    await theme.press("Space");
    await expect(theme).toBeFocused();
    await expect(theme).toHaveCSS("outline-style", "solid");

    await page.addStyleTag({
      content:
        ".home-table :is(th, td, span, a, div), .hm-btn { font-size: 30px !important; line-height: 44px !important; }",
    });
    const overflowing = await page
      .locator(".home-table :is(th, td), .hm-btn")
      .evaluateAll((elements) =>
        elements
          .filter(
            (el) => el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1,
          )
          .map((el) => el.textContent),
      );
    expect(overflowing).toEqual([]);
    await context.close();
  } finally {
    await pool.end();
  }
});
