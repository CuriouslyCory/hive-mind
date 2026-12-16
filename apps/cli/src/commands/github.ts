import { randomUUID } from "node:crypto";
import { join } from "node:path";
import {
  availableBacklogSchema,
  githubBindingSchema,
  githubFieldsSchema,
  githubRepositorySchema,
  ISSUES_BACKLOG_KEY,
} from "@hivemind/contract";
import type { z } from "zod";
import type { HivemindApi } from "../client.ts";
import type { CommandContext, CommandDefinition } from "../command.ts";
import { configDir } from "../credentials/file.ts";
import { CliError, isCliError, usageError } from "../errors.ts";
import { ensurePrivateDir, readFileNoFollow, writeFileAtomic } from "../fs-safe.ts";
import { GithubFailure, githubClient } from "../github.ts";
import { digest } from "../hooks/state.ts";
import { PROJECT_OPTION, projectOf, stringOption } from "./coordination.ts";

type Queue = z.infer<typeof availableBacklogSchema>;
type Binding = z.infer<typeof githubBindingSchema>;

async function queueOf(api: HivemindApi, id: string) {
  return availableBacklogSchema.parse((await api.getScratchpad(id, ISSUES_BACKLOG_KEY)).view);
}

function localBinding(context: CommandContext, id: string) {
  return join(configDir(context.env), `github-${digest(context.origin().origin, id)}.json`);
}

function tracked(queue: Queue, repository: string) {
  return queue.phases.flatMap((phase) =>
    phase.entries.flatMap((entry) =>
      entry.source?.repository === repository ? [entry.source.number] : [],
    ),
  );
}

export async function githubBriefing(api: HivemindApi, id: string) {
  return githubOverview(await queueOf(api, id));
}

export function githubOverview({ github, refresh, phases }: Queue) {
  if (!github || !refresh) return undefined;
  return {
    repository: github.repository,
    enabled: github.enabled,
    cursor: github.cursor,
    lastSuccess: github.lastSuccess,
    ...refresh,
    actionable: refresh.actionable.slice(0, 5),
    changes: github.changes.slice(0, 5),
    review: phases
      .flatMap((phase) =>
        phase.entries.filter((entry) => entry.github?.review).map((entry) => entry.key),
      )
      .slice(0, 5),
  };
}

async function refresh(
  context: CommandContext,
  api: HivemindApi,
  id: string,
  queue: Queue,
  binding: Binding,
  force: boolean,
) {
  const config = queue.github;
  if (
    !config?.enabled ||
    config.repository !== binding.repository ||
    config.fields.join() !== binding.fields.join() ||
    config.repositoryId !== binding.repositoryId
  )
    throw usageError("Import this repository on this machine first.");
  if (queue.refresh?.running || (!force && !queue.refresh?.stale)) return "skipped";
  const scanId = randomUUID();
  const key = "github";
  let start: Awaited<ReturnType<HivemindApi["changeBacklog"]>>;
  try {
    start = await api.changeBacklog(id, {
      expectedRevision: queue.revision,
      change: { op: "githubStart", key, scanId, force },
    });
  } catch (error) {
    if (isCliError(error) && error.code === "CONFLICT" && (await queueOf(api, id)).refresh?.running)
      return "skipped";
    throw error;
  }
  if (!start.changed) return "skipped";
  try {
    const result = await githubClient(context, binding.repository).scan(
      binding,
      tracked(queue, binding.repository),
      force ? null : config.cursor,
    );
    await api.changeBacklog(id, {
      expectedRevision: start.revision,
      change: { op: "githubSync", key, scanId, ...result },
    });
    return "refreshed";
  } catch (error) {
    const failure = error instanceof GithubFailure ? error.code : "reconciliation-failed";
    const latest = await queueOf(api, id);
    if (latest.github?.lease?.id === scanId) {
      await api.changeBacklog(id, {
        expectedRevision: latest.revision,
        change: { op: "githubFail", key, scanId, error: failure },
      });
    } else if (latest.github?.lastSuccess !== config.lastSuccess && !latest.refresh?.partial)
      return "refreshed";
    throw error;
  }
}

async function readBinding(context: CommandContext, id: string) {
  const file = await readFileNoFollow(localBinding(context, id), {
    maxBytes: 1024,
    requireOwner: true,
    requirePrivate: true,
  });
  return file && githubBindingSchema.parse(JSON.parse(file.toString("utf8")));
}

export async function backgroundRefresh(context: CommandContext, id: string, principal: string) {
  const binding = await readBinding(context, id);
  if (!binding) return;
  const api = await context.api({ signal: context.signal, timeoutMs: 8000 });
  const me = await api.me();
  if (digest(me.kind, me.kind === "user" ? me.user.id : me.keyId) !== principal) return;
  await refresh(context, api, id, await queueOf(api, id), binding, false);
}

export const backlogGithub: CommandDefinition = {
  name: "backlog github",
  summary: "Preview, import or rescan one GitHub repository with local gh",
  examples: [
    "hivemind backlog github --preview owner/repo",
    "hivemind backlog github --import owner/repo",
    "hivemind backlog github --rescan",
  ],
  options: {
    project: PROJECT_OPTION,
    fields: {
      type: "string",
      valueName: "list",
      description: "Optional preview/import fields (default dependencies,labels,pulls or use none)",
    },
    preview: {
      type: "string",
      valueName: "owner/repo",
      description: "Read projected GitHub fields without saving",
    },
    import: {
      type: "string",
      valueName: "owner/repo",
      description: "Enable Project refresh and opt this machine in",
    },
    rescan: { type: "boolean", description: "Repair from all open and previously linked issues" },
    disable: { type: "boolean", description: "Stop automatic refresh for the Project" },
  },
  async run(context) {
    const id = await projectOf(context);
    const preview = stringOption(context, "preview");
    const name = preview ?? stringOption(context, "import");
    if (
      ["preview", "import", "rescan", "disable"].filter((key) => context.options[key]).length !==
        1 ||
      (name !== undefined && !githubRepositorySchema.safeParse(name).success)
    )
      throw usageError("Choose --preview owner/repo, --import owner/repo, --rescan or --disable.");
    const fieldList = stringOption(context, "fields");
    const fields = githubFieldsSchema.safeParse(
      fieldList === "none" ? [] : (fieldList ?? "dependencies,labels,pulls").split(",").sort(),
    );
    if (!fields.success || (fieldList !== undefined && !name))
      throw usageError(
        "Use --fields with --preview or --import. Choose dependencies,labels,pulls or none.",
      );
    const api = await context.api();
    let queue = await queueOf(api, id);
    try {
      if (context.options.disable) {
        if (!queue.github) throw usageError("No repository configured.");
        const { repository, repositoryId, fields } = queue.github;
        const data = await api.changeBacklog(id, {
          expectedRevision: queue.revision,
          change: {
            op: "githubConfigure",
            key: "github",
            repository,
            repositoryId,
            fields,
            enabled: false,
          },
        });
        return { data, human: ["GitHub refresh disabled."] };
      }
      const client = name ? githubClient(context, name) : null;
      const binding = client ? await client.identify(fields.data) : await readBinding(context, id);
      if (!binding) throw usageError("Run --import owner/repo on this machine first.");
      if (preview && client) {
        const data = await client.scan(binding, tracked(queue, binding.repository), null);
        return {
          data,
          human: data.issues.map(
            (issue) =>
              `#${issue.number}  ${issue.state}  ${issue.title}  ${issue.labels.join(", ")}`,
          ),
        };
      }
      if (name) {
        if (!queue.github?.enabled) {
          await api.changeBacklog(id, {
            expectedRevision: queue.revision,
            change: { op: "githubConfigure", key: "github", ...binding, enabled: true },
          });
          queue = await queueOf(api, id);
        }
        if (
          queue.github?.repositoryId !== binding.repositoryId ||
          queue.github.fields.join() !== binding.fields.join() ||
          queue.github.repository !== binding.repository
        )
          throw usageError(
            "Repository or fields differ from the Project binding. See backlog show --json.",
          );
        await ensurePrivateDir(configDir(context.env), { create: true });
        await writeFileAtomic(localBinding(context, id), JSON.stringify(binding), 0o600);
      }
      const status = await refresh(context, api, id, queue, binding, true);
      const data = { status, ...(await githubBriefing(api, id)) };
      return {
        data,
        human: [
          `GitHub ${binding.repository} ${status}.`,
          ...(data.changes ?? []).map((item) => `${item.key}  ${item.reason}`),
        ],
      };
    } catch (error) {
      if (error instanceof GithubFailure)
        throw new CliError(
          "IO_ERROR",
          `GitHub refresh failed (${error.code}). Check gh access and retry.`,
        );
      throw error;
    }
  },
};
