import { randomUUID } from "node:crypto";
import { createDb } from "@hivemind/db";
import {
  type Browser,
  type BrowserContext,
  expect,
  type Locator,
  type Page,
} from "@playwright/test";
import { type TestHelpers, testUtils } from "better-auth/plugins";
import type pg from "pg";
import { createAuth } from "../../src/server/auth";
import { E2E_AUTH_ENV, E2E_BASE_URL, E2E_SERVES_BUILD } from "./e2e-env";

export async function testUsers(pool: pg.Pool): Promise<TestHelpers> {
  const auth = createAuth({
    db: createDb(pool),
    secret: E2E_AUTH_ENV.BETTER_AUTH_SECRET,
    github: {
      clientId: E2E_AUTH_ENV.GITHUB_CLIENT_ID,
      clientSecret: E2E_AUTH_ENV.GITHUB_CLIENT_SECRET,
    },
    oauthProxySecret: E2E_AUTH_ENV.OAUTH_PROXY_SECRET,
    allowedHosts: [new URL(E2E_BASE_URL).host],
    plugins: [testUtils()],
  });
  return ((await auth.$context) as unknown as { test: TestHelpers }).test;
}

export async function signedInPage(browser: Browser, users: TestHelpers) {
  const user = await users.saveUser(users.createUser());
  const cookies = await users.getCookies({
    userId: user.id,
    domain: new URL(E2E_BASE_URL).hostname,
  });
  const context = await browser.newContext();
  await context.addCookies(
    cookies.map((cookie) => {
      const name = cookie.name.replace(/^__Secure-/, "");
      return E2E_SERVES_BUILD
        ? { ...cookie, name: `__Secure-${name}`, secure: true }
        : { ...cookie, name, secure: false };
    }),
  );
  return { user, context, page: await context.newPage() };
}

export async function loginSessionToken(context: BrowserContext): Promise<string> {
  const cookie = (await context.cookies()).find((c) => /\.session_token$/.test(c.name));
  if (!cookie) throw new Error("The context has no login session cookie.");
  return decodeURIComponent(cookie.value).split(".")[0] as string;
}

export async function revokeLoginSession(pool: pg.Pool, token: string): Promise<void> {
  await pool.query("delete from session where token = $1", [token]);
}

export async function addMember(pool: pg.Pool, organizationId: string, userId: string) {
  await pool.query(
    "insert into member (organization_id, user_id, role) values ($1, $2, 'member')",
    [organizationId, userId],
  );
}

export async function removeMember(pool: pg.Pool, organizationId: string, userId: string) {
  await pool.query("delete from member where organization_id = $1 and user_id = $2", [
    organizationId,
    userId,
  ]);
}

export async function personalOrganizationId(pool: pg.Pool, userId: string): Promise<string> {
  const { rows } = await pool.query<{ organization_id: string }>(
    "select organization_id from member where user_id = $1 and role = 'owner' limit 1",
    [userId],
  );
  const id = rows[0]?.organization_id;
  if (!id) throw new Error(`User ${userId} has no personal organization.`);
  return id;
}

export async function organizationName(pool: pg.Pool, organizationId: string): Promise<string> {
  const { rows } = await pool.query<{ name: string }>(
    "select name from organization where id = $1",
    [organizationId],
  );
  const name = rows[0]?.name;
  if (name === undefined) throw new Error(`Organization ${organizationId} does not exist.`);
  return name;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: string,
    what: string,
  ) {
    super(`${what}: ${status} ${body}`);
  }
}

export async function coordinationApi(users: TestHelpers, userId: string) {
  const { token } = await users.login({ userId });

  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const response = await fetch(`${E2E_BASE_URL}/api/v1${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    if (!response.ok) throw new ApiError(response.status, text, `${method} ${path}`);
    return JSON.parse(text) as T;
  }

  return {
    call,
    async createProject(organizationId: string, name: string) {
      const slug = `e2e-${randomUUID().slice(0, 12)}`;
      const { project } = await call<{ project: { id: string; name: string; slug: string } }>(
        "POST",
        "/projects",
        { organizationId, name, slug },
      );
      return project;
    },
    async startSession(
      projectId: string,
      input: {
        agent: string;
        intent: string;
        hostname?: string;
        gitBranch?: string;
        gitCommit?: string;
      },
    ) {
      const { session } = await call<{ session: { id: string } }>(
        "POST",
        `/projects/${projectId}/sessions`,
        { sessionId: randomUUID(), ...input },
      );
      return session.id;
    },
    async createPlan(
      projectId: string,
      input: { title: string; body?: string; sessionId?: string },
    ) {
      const { plan } = await call<{ plan: { id: string; key: string } }>(
        "POST",
        `/projects/${projectId}/plans`,
        { planId: randomUUID(), status: "active", ...input },
      );
      return plan;
    },
    async addTask(projectId: string, planKey: string, title: string, sessionId?: string) {
      const { task } = await call<{ task: { id: string } }>(
        "POST",
        `/projects/${projectId}/plans/${planKey}/tasks`,
        { taskId: randomUUID(), title, sessionId },
      );
      return task.id;
    },
    attach(projectId: string, sessionId: string, planRef: string, taskId?: string) {
      return call("POST", `/projects/${projectId}/sessions/${sessionId}/attach`, {
        planRef,
        taskId,
      });
    },
    claim(projectId: string, taskId: string, sessionId: string) {
      return call("POST", `/projects/${projectId}/tasks/${taskId}/claim`, { sessionId });
    },
    startTask(projectId: string, taskId: string, sessionId: string) {
      return call("POST", `/projects/${projectId}/tasks/${taskId}/start`, { sessionId });
    },
    heartbeat(projectId: string, sessionId: string, status?: "active" | "idle") {
      return call("POST", `/projects/${projectId}/sessions/${sessionId}/heartbeat`, { status });
    },
    addScope(projectId: string, sessionId: string, pattern: string) {
      return call("POST", `/projects/${projectId}/sessions/${sessionId}/scopes`, { pattern });
    },
    endSession(projectId: string, sessionId: string, summary: string) {
      return call("POST", `/projects/${projectId}/sessions/${sessionId}/end`, { summary });
    },
    appendLog(projectId: string, planKey: string, message: string, sessionId?: string) {
      return call("POST", `/projects/${projectId}/plans/${planKey}/log`, {
        eventId: randomUUID(),
        message,
        sessionId,
      });
    },
    recordDecision(projectId: string, planKey: string, text: string, sessionId?: string) {
      return call("POST", `/projects/${projectId}/plans/${planKey}/decisions`, {
        eventId: randomUUID(),
        text,
        sessionId,
      });
    },
  };
}

export type CoordinationApi = Awaited<ReturnType<typeof coordinationApi>>;

export const LIVE = { timeout: 20_000 };

export async function expectLive(page: Page) {
  await expect(page.getByTestId("live-status")).toHaveAttribute("data-state", "live", LIVE);
}

export async function openLive(page: Page, path: string) {
  await page.goto(path);
  await expectLive(page);
  await page.evaluate(() => {
    (window as unknown as { __notReloaded?: boolean }).__notReloaded = true;
  });
}

export async function expectNotReloaded(page: Page) {
  expect(
    await page.evaluate(() => (window as unknown as { __notReloaded?: boolean }).__notReloaded),
  ).toBe(true);
}

export async function followByKeyboard(page: Page, target: Locator, limit = 60) {
  await target.waitFor();
  for (let presses = 0; presses < limit; presses++) {
    if (await target.evaluate((element) => element === document.activeElement)) {
      await page.keyboard.press("Enter");
      return;
    }
    await page.keyboard.press("Tab");
  }
  throw new Error(`Tab did not reach ${target} within ${limit} presses.`);
}

export const PWNED_GLOBAL = "__hivemindPwned";

export const HOSTILE = {
  markdown: [
    "## Hostile notes",
    "",
    `<script>window.${PWNED_GLOBAL} = "script"; alert("script")</script>`,
    "",
    `<img src="x" onerror="window.${PWNED_GLOBAL} = 'img'; alert('img')">`,
    "",
    `[click me](javascript:alert(document.domain))`,
    "",
    `<a href="javascript:alert('raw')">raw link</a> <iframe src="javascript:alert('frame')"></iframe>`,
    "",
    `![tracker](https://example.com/pixel.png)`,
    "",
    "Some **safe bold** text and a [safe link](https://example.com/docs).",
  ].join("\n"),
  label: `<img src=x onerror="window.${PWNED_GLOBAL}='label'">`,
};

export function watchDialogs(page: Page): string[] {
  const dialogs: string[] = [];
  page.on("dialog", (dialog) => {
    dialogs.push(dialog.message());
    void dialog.dismiss();
  });
  return dialogs;
}

export async function expectInert(container: Locator) {
  const report = await container.evaluate((root, global) => {
    const elements = [...root.querySelectorAll("*")];
    return {
      active: root.querySelectorAll("script, iframe, object, embed, img, style").length,
      handlers: elements.flatMap((element) =>
        [...element.attributes].filter((a) => a.name.startsWith("on")).map((a) => a.name),
      ),
      unsafeLinks: [...root.querySelectorAll("a")]
        .map((a) => a.getAttribute("href") ?? "")
        .filter((href) => !/^(https?:|mailto:|\/(?!\/))/i.test(href.trim())),
      ran: (window as unknown as Record<string, unknown>)[global] ?? null,
    };
  }, PWNED_GLOBAL);
  expect(report).toEqual({ active: 0, handlers: [], unsafeLinks: [], ran: null });
}

export function canary(): string {
  return `FUTURE_SECRET_${randomUUID().replaceAll("-", "")}`;
}

export interface FutureEvent {
  projectId: string;
  type: string;
  payloadVersion: number;
  payload: unknown;
  actorUserId: string;
  actorSessionId?: string | null;
  planId?: string | null;
  taskId?: string | null;
  sessionId?: string | null;
}

export async function insertFutureEvent(
  pool: pg.Pool,
  event: FutureEvent,
): Promise<{ id: string; seq: string }> {
  const { rows } = await pool.query<{ id: string; seq: string }>(
    `insert into event (project_id, type, payload_version, payload, actor_kind, actor_user_id,
       actor_session_id, plan_id, task_id, session_id, effective_at)
     values ($1, $2, $3, $4::jsonb, 'user', $5, $6, $7, $8, $9, now())
     returning id, seq::text`,
    [
      event.projectId,
      event.type,
      event.payloadVersion,
      JSON.stringify(event.payload),
      event.actorUserId,
      event.actorSessionId ?? null,
      event.planId ?? null,
      event.taskId ?? null,
      event.sessionId ?? null,
    ],
  );
  const row = rows[0];
  if (!row) throw new Error("The future Event was not inserted.");
  return row;
}

const SSE_GLOBAL = "__hmSse";

export async function captureEventStreams(context: BrowserContext) {
  await context.addInitScript((global) => {
    const chunks: string[] = [];
    (window as unknown as Record<string, string[]>)[global] = chunks;
    const original = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const response = await original(input, init);
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (!url.includes("/events/stream") || !response.body) return response;
      const [forPage, forTest] = response.body.tee();
      void (async () => {
        const reader = forTest.getReader();
        const decoder = new TextDecoder();
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) return;
            chunks.push(decoder.decode(value, { stream: true }));
          }
        } catch {}
      })();
      return new Response(forPage, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
    };
  }, SSE_GLOBAL);
}

export async function eventStreamText(page: Page): Promise<string> {
  return page.evaluate(
    (global) =>
      ((window as unknown as Record<string, string[] | undefined>)[global] ?? []).join(""),
    SSE_GLOBAL,
  );
}

export function watchRscRequests(page: Page) {
  const requests: { url: URL; prefetch: boolean }[] = [];
  const bodies: Promise<string>[] = [];
  page.on("request", (request) => {
    const headers = request.headers();
    const url = new URL(request.url());
    if (headers.rsc !== "1" && !url.searchParams.has("_rsc")) return;
    requests.push({
      url,
      prefetch: "next-router-prefetch" in headers || "next-router-segment-prefetch" in headers,
    });
    bodies.push(
      request
        .response()
        .then((response) => response?.text() ?? "")
        .catch(() => ""),
    );
  });
  return {
    readsOf(pathname: string): number {
      return requests.filter((r) => !r.prefetch && r.url.pathname === pathname).length;
    },
    bodies(): Promise<string[]> {
      return Promise.all(bodies);
    },
  };
}
