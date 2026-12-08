import { randomUUID } from "node:crypto";
import { defineConfig, devices } from "@playwright/test";
import { E2E_AUTH_ENV, E2E_BASE_URL, E2E_SERVES_BUILD } from "./test/e2e/e2e-env";

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
if (!testDatabaseUrl) {
  throw new Error("TEST_DATABASE_URL must be set to run the browser tests.");
}
if (!process.env.E2E_DATABASE_URL) {
  const url = new URL(testDatabaseUrl);
  url.pathname = `/hivemind_e2e_${randomUUID().replaceAll("-", "")}`;
  process.env.E2E_DATABASE_URL = url.toString();
}

export default defineConfig({
  testDir: "test/e2e",
  testMatch: "*.spec.ts",
  globalSetup: "./test/e2e/global-setup.ts",
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  workers: 1,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: E2E_BASE_URL,
    trace: "retain-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: E2E_SERVES_BUILD ? "pnpm exec next start" : "pnpm exec next dev",
    url: `${E2E_BASE_URL}/api/auth/ok`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      PORT: "3000",
      DATABASE_URL: process.env.E2E_DATABASE_URL,
      ...E2E_AUTH_ENV,
    },
  },
});
