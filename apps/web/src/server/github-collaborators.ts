import type { Db } from "@hivemind/db";
import { account, type GithubCollaborator } from "@hivemind/db/schema";
import { symmetricDecrypt } from "better-auth/crypto";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { auth } from "./auth";

export function githubRepository(url: string | null) {
  const match =
    /^(?:git@github\.com:|(?:https?|git|ssh):\/\/(?:git@)?github\.com\/)([\w-]+\/[\w.-]+?)(?:\.git)?\/?$/i.exec(
      url ?? "",
    );
  const path = match?.[1];
  return path && !path.endsWith("/.") && !path.endsWith("/..") ? path : null;
}

const githubId = z.number().int().positive().transform(String);
const repositorySchema = z.object({
  id: githubId,
  permissions: z.object({ admin: z.literal(true) }),
});
const collaboratorsSchema = z.array(z.object({ id: githubId, login: z.string().min(1) })).max(100);

export async function readCollaborators(db: Db, userId: string, repository: string) {
  const [github] = await db
    .select({ token: account.accessToken })
    .from(account)
    .where(and(eq(account.userId, userId), eq(account.providerId, "github")))
    .limit(1);
  if (!github?.token) throw new Error("GitHub account required");
  const accessToken = await symmetricDecrypt({
    data: github.token,
    key: (await auth.$context).secretConfig,
  });
  if (!accessToken) throw new Error("GitHub authorization required");
  return fetchCollaborators(repository, accessToken);
}

async function fetchCollaborators(repository: string, token: string) {
  const signal = AbortSignal.timeout(8000);
  async function get(path: string) {
    const response = await fetch(`https://api.github.com/repos/${repository}${path}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" },
      signal,
      redirect: "error",
      cache: "no-store",
    });
    if (!response.ok) throw new Error("GitHub request failed");
    return response;
  }
  const { id } = repositorySchema.parse(await (await get("")).json());
  const collaborators: GithubCollaborator[] = [];
  for (let page = 1; page <= 10; page++) {
    const response = await get(`/collaborators?affiliation=all&per_page=100&page=${page}`);
    collaborators.push(...collaboratorsSchema.parse(await response.json()));
    if (!response.headers.get("link")?.includes('rel="next"')) return { id, collaborators };
  }
  throw new Error("Too many collaborators");
}
