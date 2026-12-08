import { defaultKeyHasher } from "@better-auth/api-key";
import { PROJECT_KEY_PERMISSIONS, type ProjectKeyPermission } from "@hivemind/contract";
import type { Db, DbOrTransaction } from "@hivemind/db";
import { apikey, project, projectApiKey } from "@hivemind/db/schema";
import { and, eq, gt, isNull, or } from "drizzle-orm";
import { type Auth, PROJECT_KEY_PREFIX } from "../auth";

export interface UserPrincipal {
  kind: "user";
  user: { id: string; name: string; email: string };
  loginSessionId: string;
}

export interface ProjectKeyPrincipal {
  kind: "projectKey";
  keyId: string;
  organizationId: string;
  projectId: string;
  permissions: readonly ProjectKeyPermission[];
}

export type ApiPrincipal = UserPrincipal | ProjectKeyPrincipal;

export interface ApiDeps {
  auth: Auth;
  db: Db;
}

const DEFAULT_KEY_CONFIG_ID = "default";

export async function resolvePrincipal(
  deps: ApiDeps,
  request: Request,
): Promise<ApiPrincipal | null> {
  const token = bearerToken(request.headers.get("authorization"));
  if (!token) return null;
  return token.startsWith(PROJECT_KEY_PREFIX)
    ? resolveProjectKey(deps, request, token)
    : resolveLoginSession(deps, request, token);
}

export function bearerToken(header: string | null): string | null {
  const match = /^Bearer ([\x21-\x7e]+)$/i.exec(header?.trim() ?? "");
  return match?.[1] ?? null;
}

export function withoutCredentials(request: Request): Headers {
  const headers = new Headers(request.headers);
  headers.delete("cookie");
  headers.delete("authorization");
  headers.delete("x-api-key");
  if (!headers.has("host")) headers.set("host", new URL(request.url).host);
  return headers;
}

function withBearer(headers: Headers, token: string): Headers {
  headers.set("authorization", `Bearer ${token}`);
  return headers;
}

async function resolveLoginSession(
  { auth }: ApiDeps,
  request: Request,
  token: string,
): Promise<UserPrincipal | null> {
  const result = await auth.api.getSession({
    headers: withBearer(withoutCredentials(request), token),
    query: { disableCookieCache: true },
  });
  if (!result) return null;
  const { id, name, email } = result.user;
  return { kind: "user", user: { id, name, email }, loginSessionId: result.session.id };
}

async function resolveProjectKey(
  { auth, db }: ApiDeps,
  request: Request,
  token: string,
): Promise<ProjectKeyPrincipal | null> {
  const verified = await auth.api.verifyApiKey({
    headers: withoutCredentials(request),
    body: { key: token },
  });
  if (!verified.valid || !verified.key) {
    if (verified.error?.code === UNVERIFIED_CODE) await assertNoLiveKey(db, token);
    return null;
  }

  return readLiveProjectKey(
    db,
    { keyId: verified.key.id, organizationId: verified.key.referenceId },
    new Date(),
  );
}

export async function readLiveProjectKey(
  db: DbOrTransaction,
  key: { keyId: string; organizationId: string },
  now: Date,
): Promise<ProjectKeyPrincipal | null> {
  const [bound] = await db
    .select({
      keyId: apikey.id,
      organizationId: projectApiKey.organizationId,
      projectId: projectApiKey.projectId,
    })
    .from(apikey)
    .innerJoin(
      projectApiKey,
      and(eq(projectApiKey.keyId, apikey.id), eq(projectApiKey.organizationId, apikey.referenceId)),
    )
    .innerJoin(
      project,
      and(
        eq(project.id, projectApiKey.projectId),
        eq(project.organizationId, projectApiKey.organizationId),
      ),
    )
    .where(
      and(eq(apikey.id, key.keyId), eq(apikey.referenceId, key.organizationId), ...liveKey(now)),
    )
    .limit(1);
  if (!bound) return null;
  return { kind: "projectKey", ...bound, permissions: PROJECT_KEY_PERMISSIONS };
}

const UNVERIFIED_CODE = "INVALID_API_KEY";

async function assertNoLiveKey(db: Db, token: string): Promise<void> {
  const [live] = await db
    .select({ id: apikey.id })
    .from(apikey)
    .where(and(eq(apikey.key, await defaultKeyHasher(token)), ...liveKey(new Date())))
    .limit(1);
  if (live) {
    throw new Error(
      `Project key ${live.id} could not be verified: the api-key plugin failed without a verdict (see its log).`,
    );
  }
}

function liveKey(now: Date) {
  return [
    eq(apikey.configId, DEFAULT_KEY_CONFIG_ID),
    eq(apikey.enabled, true),
    isNull(apikey.permissions),
    or(isNull(apikey.expiresAt), gt(apikey.expiresAt, now)),
  ];
}
