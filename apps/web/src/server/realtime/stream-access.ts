import type { DbOrTransaction } from "@hivemind/db";
import { session } from "@hivemind/db/schema";
import { ORPCError } from "@orpc/server";
import { and, eq, gt } from "drizzle-orm";
import { requireReadableProject } from "../api/authorize";
import { type ApiPrincipal, readLiveProjectKey, type UserPrincipal } from "../api/principal";
import type { Auth } from "../auth";
import type { StreamAccess } from "./event-stream";

export async function recheckStreamAccess(
  executor: DbOrTransaction,
  principal: ApiPrincipal,
  projectId: string,
): Promise<StreamAccess> {
  const now = new Date();
  let current: ApiPrincipal;
  if (principal.kind === "user") {
    if (!(await loginSessionIsLive(executor, principal, now))) {
      return { ok: false, code: "UNAUTHORIZED" };
    }
    current = principal;
  } else {
    const key = await readLiveProjectKey(
      executor,
      { keyId: principal.keyId, organizationId: principal.organizationId },
      now,
    );
    if (!key) return { ok: false, code: "UNAUTHORIZED" };
    current = key;
  }
  try {
    await requireReadableProject(executor, current, projectId);
  } catch (error) {
    if (error instanceof ORPCError && error.code === "NOT_FOUND") {
      return { ok: false, code: "NOT_FOUND" };
    }
    throw error;
  }
  return { ok: true };
}

async function loginSessionIsLive(
  executor: DbOrTransaction,
  user: UserPrincipal,
  now: Date,
): Promise<boolean> {
  const [row] = await executor
    .select({ id: session.id })
    .from(session)
    .where(
      and(
        eq(session.id, user.loginSessionId),
        eq(session.userId, user.user.id),
        gt(session.expiresAt, now),
      ),
    )
    .limit(1);
  return row !== undefined;
}

export async function resolveCookiePrincipal(
  auth: Auth,
  request: Request,
): Promise<UserPrincipal | null> {
  const headers = new Headers(request.headers);
  headers.delete("authorization");
  headers.delete("x-api-key");
  if (!headers.has("host")) headers.set("host", new URL(request.url).host);
  const result = await auth.api.getSession({
    headers,
    query: { disableCookieCache: true, disableRefresh: true },
  });
  if (!result) return null;
  const { id, name, email } = result.user;
  return { kind: "user", user: { id, name, email }, loginSessionId: result.session.id };
}
