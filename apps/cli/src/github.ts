import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  type GithubIssue,
  type GithubSync,
  githubBindingSchema,
  githubIssueSchema,
  githubRepositorySchema,
  MAX_PLAN_TITLE_LENGTH,
} from "@hivemind/contract";
import { z } from "zod";
import type { CommandContext } from "./command.ts";
import { digest } from "./hooks/state.ts";

type Binding = z.infer<typeof githubBindingSchema>;
export class GithubFailure extends Error {
  readonly code: NonNullable<GithubSync["error"]>;
  constructor(code: NonNullable<GithubSync["error"]>) {
    super(code);
    this.code = code;
  }
}

const pageInfo = z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() });
function links<T extends z.ZodType>(schema: T) {
  return z.object({
    nodes: z.array(schema),
    pageInfo: z.object({ hasNextPage: z.literal(false) }),
  });
}
const related = z.object({ number: z.int().positive(), repository: z.object({ id: z.string() }) });
const issueSchema = z.object({
  id: z.string(),
  number: z.int().positive(),
  title: z.string(),
  body: z.string(),
  state: z.enum(["OPEN", "CLOSED"]),
  updatedAt: z.iso.datetime(),
  labels: links(z.object({ name: z.string() })),
  blockedBy: links(related.extend({ state: z.enum(["OPEN", "CLOSED"]) })),
  closedByPullRequestsReferences: links(
    related.extend({ state: z.enum(["OPEN", "MERGED", "CLOSED"]) }),
  ),
});
function selection(fields: Binding["fields"]) {
  return `id number title body state updatedAt
 ${fields.includes("labels") ? "labels(first:32){nodes{name} pageInfo{hasNextPage}}" : ""}
 ${fields.includes("dependencies") ? "blockedBy(first:32){nodes{number state repository{id}} pageInfo{hasNextPage}}" : ""}
 ${fields.includes("pulls") ? "closedByPullRequestsReferences(first:32,includeClosedPrs:true){nodes{number state repository{id}} pageInfo{hasNextPage}}" : ""}`;
}

function projectIssue(input: unknown, { repositoryId, fields }: Binding) {
  const empty = { nodes: [], pageInfo: { hasNextPage: false } };
  const parsed = issueSchema.safeParse(
    input && typeof input === "object"
      ? {
          ...input,
          ...(!fields.includes("labels") && { labels: empty }),
          ...(!fields.includes("dependencies") && { blockedBy: empty }),
          ...(!fields.includes("pulls") && { closedByPullRequestsReferences: empty }),
        }
      : input,
  );
  if (!parsed.success) throw new GithubFailure(input ? "incomplete" : "inaccessible");
  const issue = parsed.data;
  const blockers = issue.blockedBy.nodes.filter((item) => item.state === "OPEN");
  const result = githubIssueSchema.safeParse({
    issueId: issue.id,
    number: issue.number,
    title: issue.title
      .replace(/\p{Cc}/gu, " ")
      .slice(0, MAX_PLAN_TITLE_LENGTH)
      .toWellFormed(),
    state: issue.state.toLowerCase(),
    updatedAt: issue.updatedAt,
    contentHash: digest(issue.title, issue.body),
    labels: issue.labels.nodes.map((item) => item.name).sort(),
    blockedBy: blockers
      .filter((item) => item.repository.id === repositoryId)
      .map((item) => item.number)
      .sort((a, b) => a - b),
    externalBlocker: blockers.some((item) => item.repository.id !== repositoryId),
    pulls: issue.closedByPullRequestsReferences.nodes
      .filter((item) => item.repository.id === repositoryId)
      .map((item) => ({ number: item.number, state: item.state.toLowerCase() }))
      .sort((a, b) => a.number - b.number),
  });
  if (!result.success) throw new GithubFailure("incomplete");
  return result.data;
}

export function githubClient(context: Pick<CommandContext, "env" | "signal">, name: string) {
  const repository = githubRepositorySchema.parse(name).toLowerCase();
  const [owner, repo] = repository.split("/");
  const { HOME, PATH, XDG_CONFIG_HOME, GH_CONFIG_DIR, GH_TOKEN, GITHUB_TOKEN } = context.env;
  const signal = AbortSignal.any([context.signal, AbortSignal.timeout(45_000)]);
  let remaining = 24;
  async function query(selection: string) {
    if (remaining-- <= 0) throw new GithubFailure("incomplete");
    const document = `query {repository(owner:"${owner}",name:"${repo}"){id nameWithOwner ${selection}}}`;
    let result: unknown;
    try {
      const { stdout } = await promisify(execFile)(
        "gh",
        ["api", "graphql", "--hostname", "github.com", "-f", `query=${document}`],
        {
          cwd: "/",
          env: {
            HOME,
            PATH,
            XDG_CONFIG_HOME,
            GH_CONFIG_DIR,
            GH_TOKEN,
            GITHUB_TOKEN,
            GH_PROMPT_DISABLED: "1",
          },
          timeout: 12_000,
          signal,
          maxBuffer: 4 * 1024 * 1024,
        },
      );
      result = JSON.parse(stdout);
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      throw new GithubFailure(
        /rate.?limit|429/i.test(message)
          ? "rate-limited"
          : /not found|forbidden|could not resolve|403/i.test(message)
            ? "inaccessible"
            : "provider-unavailable",
      );
    }
    const parsed = z
      .object({
        data: z.object({
          repository: z.looseObject({ id: z.string(), nameWithOwner: z.string() }),
        }),
        errors: z.never().optional(),
      })
      .safeParse(result);
    if (!parsed.success) throw new GithubFailure("inaccessible");
    const row = parsed.data.data.repository;
    if (row.nameWithOwner.toLowerCase() !== repository)
      throw new GithubFailure("identity-mismatch");
    return row;
  }
  async function identify(fields: Binding["fields"]) {
    const row = await query("");
    return githubBindingSchema.parse({ repository, repositoryId: row.id, fields });
  }
  async function scan(binding: Binding, tracked: number[], since: string | null) {
    const fields = selection(binding.fields);
    const issues = new Map<string, GithubIssue>();
    const numbers = new Map<number, string>();
    let cursor = since;
    async function read(selection: string) {
      const row = await query(selection);
      if (row.id !== binding.repositoryId || binding.repository !== repository)
        throw new GithubFailure("identity-mismatch");
      return row;
    }
    function observe(raw: unknown) {
      const issue = projectIssue(raw, binding);
      if (!cursor || Date.parse(issue.updatedAt) > Date.parse(cursor)) cursor = issue.updatedAt;
      if (issue.state === "closed" && !tracked.includes(issue.number) && !issues.has(issue.issueId))
        return;
      const previous = issues.get(issue.issueId);
      const id = numbers.get(issue.number);
      if ((id && id !== issue.issueId) || (previous && previous.number !== issue.number))
        throw new GithubFailure("identity-mismatch");
      if (!previous || Date.parse(issue.updatedAt) >= Date.parse(previous.updatedAt))
        issues.set(issue.issueId, issue);
      numbers.set(issue.number, issue.issueId);
      if (issues.size > 120) throw new GithubFailure("incomplete");
    }
    async function pages(filter: string) {
      let after: string | null = null;
      do {
        const row = await read(
          `issues(first:25,after:${JSON.stringify(after)},orderBy:{field:CREATED_AT,direction:ASC},filterBy:{${filter}}){nodes{${fields}} pageInfo{hasNextPage endCursor}}`,
        );
        const page = z.object({ nodes: z.array(z.unknown()), pageInfo }).safeParse(row.issues);
        if (!page.success) throw new GithubFailure("incomplete");
        for (const item of page.data.nodes) observe(item);
        if (!page.data.pageInfo.hasNextPage) break;
        if (!page.data.pageInfo.endCursor || page.data.pageInfo.endCursor === after)
          throw new GithubFailure("incomplete");
        after = page.data.pageInfo.endCursor;
      } while (after);
    }
    await pages("states:[OPEN]");
    if (since)
      await pages(
        `states:[OPEN,CLOSED],since:"${new Date(Date.parse(since) - 1000).toISOString()}"`,
      );
    const missing = tracked.filter((number) => !numbers.has(number));
    for (let start = 0; start < missing.length; start += 25) {
      const chunk = missing.slice(start, start + 25);
      const row = await read(
        chunk.map((number) => `i${number}:issue(number:${number}){${fields}}`).join(" "),
      );
      for (const number of chunk) observe(row[`i${number}`]);
    }
    if (tracked.some((number) => !numbers.has(number))) throw new GithubFailure("inaccessible");
    return { ...binding, issues: [...issues.values()].sort((a, b) => a.number - b.number), cursor };
  }
  return { identify, scan };
}
