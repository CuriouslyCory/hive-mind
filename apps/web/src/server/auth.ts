import { randomBytes } from "node:crypto";
import { apiKey } from "@better-auth/api-key";
import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import type { Db } from "@hivemind/db";
import * as schema from "@hivemind/db/schema";
import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { betterAuth } from "better-auth/minimal";
import { nextCookies } from "better-auth/next-js";
import { bearer, deviceAuthorization, oAuthProxy, organization } from "better-auth/plugins";
import { sql } from "drizzle-orm";
import { env } from "../env";
import { AUTH_BASE_PATH, AUTH_COOKIE_PREFIX } from "../lib/auth-config";
import { getDb } from "./db";
import { guardDeviceCodeDecisions } from "./device-code-guard";

export const LOCAL_DEV_HOST = "localhost:3000";

export const MAX_SLUG_LENGTH = 39;

export const ORGANIZATION_PATHS_DISABLED_UNTIL_M3 = [
  "/organization/invite-member",
  "/organization/cancel-invitation",
  "/organization/accept-invitation",
  "/organization/reject-invitation",
  "/organization/get-invitation",
  "/organization/list-invitations",
  "/organization/list-user-invitations",
  "/organization/remove-member",
  "/organization/update-member-role",
  "/organization/leave",
];

export const CLI_CLIENT_ID = "hivemind-cli";

export const DEVICE_CLIENT_IDS: readonly string[] = [CLI_CLIENT_ID];

export const DEVICE_CODE_EXPIRES_IN = "10m";
export const DEVICE_CODE_POLLING_INTERVAL = "5s";

export const DEVICE_VERIFICATION_PATH = "/device";

export const DEVICE_DECISION_PATHS_DISABLED = ["/device/approve", "/device/deny"];

export const PROJECT_KEY_PREFIX = "hm_";

export const PROJECT_KEY_NAME_MAX_LENGTH = 120;

export const PROJECT_KEY_MIN_EXPIRES_IN_DAYS = 1;
export const PROJECT_KEY_MAX_EXPIRES_IN_DAYS = 365;

const PROVIDER_TOKEN_PATHS_DISABLED = ["/get-access-token", "/refresh-token"];

export const API_KEY_PATHS_DISABLED = [
  "/api-key/create",
  "/api-key/get",
  "/api-key/update",
  "/api-key/delete",
  "/api-key/list",
];

export interface CreateAuthOptions {
  db: Db;
  secret: string;
  github: { clientId: string; clientSecret: string };
  oauthProxySecret: string;
  productionURL?: string | undefined;
  allowedHosts: string[];
  plugins?: BetterAuthPlugin[];
}

export interface HostPolicyInput {
  vercelEnv: "production" | "preview" | "development" | undefined;
  productionURL: string | undefined;
  deploymentHosts: (string | undefined)[];
}

export function allowedHosts(input: HostPolicyInput): string[] {
  switch (input.vercelEnv) {
    case "production": {
      if (!input.productionURL) {
        throw new Error("Production needs BETTER_AUTH_URL or VERCEL_PROJECT_PRODUCTION_URL.");
      }
      return [new URL(input.productionURL).host];
    }
    case "preview": {
      const hosts = input.deploymentHosts.filter((host): host is string => Boolean(host));
      if (hosts.length === 0) {
        throw new Error("A preview deployment needs VERCEL_URL or VERCEL_BRANCH_URL.");
      }
      return [...new Set(hosts)];
    }
    default:
      return [LOCAL_DEV_HOST];
  }
}

export function createAuth(opts: CreateAuthOptions) {
  const { db } = opts;
  return betterAuth({
    basePath: AUTH_BASE_PATH,
    disabledPaths: [
      ...ORGANIZATION_PATHS_DISABLED_UNTIL_M3,
      ...DEVICE_DECISION_PATHS_DISABLED,
      ...API_KEY_PATHS_DISABLED,
      ...PROVIDER_TOKEN_PATHS_DISABLED,
    ],
    baseURL: {
      allowedHosts: opts.allowedHosts,
    },
    secret: opts.secret,
    database: guardDeviceCodeDecisions(
      drizzleAdapter(db, { provider: "pg", schema, transaction: true }),
    ),
    socialProviders: {
      github: {
        clientId: opts.github.clientId,
        clientSecret: opts.github.clientSecret,
        mapProfileToUser: (profile) => ({ githubLogin: profile.login }),
      },
    },
    user: {
      additionalFields: {
        githubLogin: { type: "string", required: false },
      },
    },
    account: {
      encryptOAuthTokens: true,
    },
    advanced: {
      cookiePrefix: AUTH_COOKIE_PREFIX,
      disableOriginCheck: false,
      database: { generateId: "uuid" },
    },
    databaseHooks: {
      user: {
        create: {
          after: async (user) => {
            await ensurePersonalOrganization(db, user);
          },
        },
        update: {
          before: async (changes) => !("githubLogin" in changes),
        },
      },
      session: {
        create: {
          before: async (loginSession) => {
            if (loginSession.activeOrganizationId) return;
            return {
              data: { activeOrganizationId: await defaultOrganizationId(db, loginSession.userId) },
            };
          },
        },
      },
    },
    plugins: [
      organization({
        allowUserToCreateOrganization: false,
        disableOrganizationDeletion: true,
      }),
      oAuthProxy({ productionURL: opts.productionURL, secret: opts.oauthProxySecret }),
      deviceAuthorization({
        expiresIn: DEVICE_CODE_EXPIRES_IN,
        interval: DEVICE_CODE_POLLING_INTERVAL,
        verificationUri: DEVICE_VERIFICATION_PATH,
        validateClient: (clientId) => DEVICE_CLIENT_IDS.includes(clientId),
      }),
      rejectDeviceUserPreBinding(),
      bearer({ requireSignature: false }),
      apiKey({
        references: "organization",
        defaultPrefix: PROJECT_KEY_PREFIX,
        disableKeyHashing: false,
        enableSessionForAPIKeys: false,
        enableMetadata: false,
        maximumNameLength: PROJECT_KEY_NAME_MAX_LENGTH,
        keyExpiration: {
          defaultExpiresIn: null,
          minExpiresIn: PROJECT_KEY_MIN_EXPIRES_IN_DAYS,
          maxExpiresIn: PROJECT_KEY_MAX_EXPIRES_IN_DAYS,
        },
        rateLimit: { enabled: false },
      }),
      ...(opts.plugins ?? []),
      nextCookies(),
    ],
  });
}

export type Auth = ReturnType<typeof createAuth>;

export function isRawApiKeyPath(pathname: string): boolean {
  const segments = authPathSegments(pathname);
  return segments === null || segments.some((segment) => segment.startsWith("api-key"));
}

const CLOSED_ROUTES = [
  ...PROVIDER_TOKEN_PATHS_DISABLED,
  ...ORGANIZATION_PATHS_DISABLED_UNTIL_M3,
  ...DEVICE_DECISION_PATHS_DISABLED,
].map((path) => path.split("/").filter(Boolean));

export function isClosedAuthPath(pathname: string): boolean {
  const segments = authPathSegments(pathname);
  if (segments === null || segments.some((segment) => segment.startsWith("api-key"))) return true;
  const readings = [
    resolveDotSegments(segments),
    segments.filter((segment) => segment !== "." && segment !== ".."),
  ];
  return readings.some((reading) =>
    CLOSED_ROUTES.some((route) =>
      reading.some((_, start) => route.every((part, offset) => reading[start + offset] === part)),
    ),
  );
}

function authPathSegments(pathname: string): string[] | null {
  let decoded = pathname;
  for (let round = 0; ; round++) {
    let next: string;
    try {
      next = decodeURIComponent(decoded);
    } catch {
      return null;
    }
    if (next === decoded) break;
    if (round === 4) return null;
    decoded = next;
  }
  return decoded
    .toLowerCase()
    .split(/[/\\]+/)
    .map((segment) => segment.trim())
    .filter(Boolean);
}

function resolveDotSegments(segments: string[]): string[] {
  const resolved: string[] = [];
  for (const segment of segments) {
    if (segment === "..") resolved.pop();
    else if (segment !== ".") resolved.push(segment);
  }
  return resolved;
}

function rejectDeviceUserPreBinding(): BetterAuthPlugin {
  return {
    id: "hivemind-device-no-user-binding",
    hooks: {
      before: [
        {
          matcher: (ctx) => ctx.path === "/device/code",
          handler: createAuthMiddleware(async (ctx) => {
            const body: unknown = ctx.body;
            let named = typeof body === "object" && body !== null && "user_id" in body;
            const contentType = ctx.request?.headers.get("content-type")?.toLowerCase() ?? "";
            if (
              !named &&
              ctx.request &&
              contentType.includes("application/x-www-form-urlencoded")
            ) {
              named = new URLSearchParams(await ctx.request.clone().text()).has("user_id");
            }
            if (named) {
              throw new APIError("BAD_REQUEST", {
                error: "invalid_request",
                error_description: "user_id is not accepted",
              });
            }
          }),
        },
      ],
    },
  };
}

async function ensurePersonalOrganization(
  db: Db,
  user: { id: string; name: string; email: string; githubLogin?: unknown },
): Promise<string> {
  const base = slugify(
    typeof user.githubLogin === "string" && user.githubLogin
      ? user.githubLogin
      : user.name || (user.email.split("@")[0] ?? ""),
  );
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${user.id}::text, 0))`);
    const existing = await firstOrganizationId(tx, user.id);
    if (existing) return existing;

    for (let attempt = 0; attempt < 5; attempt++) {
      const slug = attempt === 0 ? base : suffixedSlug(base, randomBytes(3).toString("hex"));
      const [created] = await tx
        .insert(schema.organization)
        .values({ name: user.name || slug, slug })
        .onConflictDoNothing({ target: schema.organization.slug })
        .returning({ id: schema.organization.id });
      if (!created) continue;
      await tx
        .insert(schema.member)
        .values({ organizationId: created.id, userId: user.id, role: "owner" });
      return created.id;
    }
    throw new Error(`Could not find a free organization slug for user ${user.id}.`);
  });
}

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

async function firstOrganizationId(db: Db | Tx, userId: string): Promise<string | undefined> {
  const first = await db.query.member.findFirst({
    columns: { organizationId: true },
    where: (member, { eq }) => eq(member.userId, userId),
    orderBy: (member, { asc }) => [asc(member.createdAt)],
  });
  return first?.organizationId;
}

async function defaultOrganizationId(db: Db, userId: string): Promise<string> {
  const first = await firstOrganizationId(db, userId);
  if (first) return first;

  const user = await db.query.user.findFirst({ where: (user, { eq }) => eq(user.id, userId) });
  if (!user) throw new Error(`User ${userId} does not exist.`);
  return ensurePersonalOrganization(db, user);
}

export function slugify(value: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_SLUG_LENGTH)
    .replace(/-+$/, "");
  return slug || "user";
}

export function suffixedSlug(base: string, suffix: string): string {
  const room = MAX_SLUG_LENGTH - suffix.length - 1;
  return `${base.slice(0, room).replace(/-+$/, "")}-${suffix}`;
}

function productionURLFromEnv(): string | undefined {
  if (env.BETTER_AUTH_URL) return env.BETTER_AUTH_URL;
  const onVercel = env.VERCEL_ENV === "production" || env.VERCEL_ENV === "preview";
  if (onVercel && env.VERCEL_PROJECT_PRODUCTION_URL) {
    return `https://${env.VERCEL_PROJECT_PRODUCTION_URL}`;
  }
  return undefined;
}

let instance: Auth | undefined;

function load(): Auth {
  if (instance) return instance;
  const productionURL = productionURLFromEnv();
  instance = createAuth({
    db: getDb(),
    secret: env.BETTER_AUTH_SECRET,
    github: { clientId: env.GITHUB_CLIENT_ID, clientSecret: env.GITHUB_CLIENT_SECRET },
    oauthProxySecret: env.OAUTH_PROXY_SECRET,
    productionURL,
    allowedHosts: allowedHosts({
      vercelEnv: env.VERCEL_ENV,
      productionURL,
      deploymentHosts: [env.VERCEL_URL, env.VERCEL_BRANCH_URL],
    }),
  });
  return instance;
}

export const auth: Auth = new Proxy({} as Auth, {
  get: (_target, key) => Reflect.get(load(), key),
  has: (_target, key) => Reflect.has(load(), key),
  ownKeys: () => Reflect.ownKeys(load()),
  getOwnPropertyDescriptor: (_target, key) => Reflect.getOwnPropertyDescriptor(load(), key),
});
