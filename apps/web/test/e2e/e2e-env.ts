export const E2E_BASE_URL = "http://localhost:3000";

export const E2E_SERVES_BUILD = process.env.E2E_SERVER === "start";

export const E2E_AUTH_ENV = {
  BETTER_AUTH_SECRET: "e2e-better-auth-secret-not-a-real-secret",
  GITHUB_CLIENT_ID: "e2e-github-client-id",
  GITHUB_CLIENT_SECRET: "e2e-github-client-secret",
  OAUTH_PROXY_SECRET: "e2e-oauth-proxy-secret-not-a-real-secret",
};

export function e2eDatabaseUrl(): string {
  const url = process.env.E2E_DATABASE_URL;
  if (!url) throw new Error("E2E_DATABASE_URL is not set; run through playwright.config.ts.");
  return url;
}
