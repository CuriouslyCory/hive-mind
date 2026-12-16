import { execFile } from "node:child_process";
import { basename, join } from "node:path";
import {
  CONFIG_FILENAME,
  idSchema,
  isRepoUrl,
  MAX_REPO_URL_LENGTH,
  projectNameSchema,
  projectSlugSchema,
} from "@hivemind/contract";
import type { ApiPrincipal, ApiProject, HivemindApi } from "../client.ts";
import type { CommandContext, CommandDefinition } from "../command.ts";
import { type ConfigWriteResult, readConfigFile, writeProjectConfig } from "../config.ts";
import {
  CLI_ERROR_CODES,
  CliError,
  isCliError,
  isUncertainOutcome,
  usageError,
} from "../errors.ts";
import { harnesses, harnessNames } from "../hooks/harness.ts";
import { bindingDirFor, type DiscoveredConfig } from "../project-resolution.ts";
import { manageHarness } from "./harness.ts";

export interface InitData {
  project: ApiProject;
  created: boolean;
  config: { path: string; status: ConfigWriteResult["status"] };
}

const GIT_TIMEOUT_MS = 5_000;
const LIST_LIMIT = 100;

export function gitOriginUrl(dir: string, env: CommandContext["env"]): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      "git",
      ["remote", "get-url", "origin"],
      {
        cwd: dir,
        timeout: GIT_TIMEOUT_MS,
        maxBuffer: 16 * 1024,
        env: { PATH: env.PATH, HOME: env.HOME, GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" },
        windowsHide: true,
      },
      (error, stdout) => {
        if (error) {
          resolve(null);
          return;
        }
        const url = String(stdout).trim();
        resolve(url === "" || url.includes("\n") ? null : url);
      },
    );
  });
}

function validRepoUrl(value: string): boolean {
  return value.length <= MAX_REPO_URL_LENGTH && isRepoUrl(value);
}

interface InitOptions {
  project: string | undefined;
  name: string | undefined;
  slug: string | undefined;
  org: string | undefined;
  repoUrl: string | undefined;
  replace: boolean;
}

function hasCreateOptions(options: InitOptions): boolean {
  return (
    options.name !== undefined ||
    options.slug !== undefined ||
    options.org !== undefined ||
    options.repoUrl !== undefined
  );
}

function readOptions(context: CommandContext): InitOptions {
  const text = (name: string) => {
    const value = context.options[name];
    return typeof value === "string" ? value : undefined;
  };
  const options: InitOptions = {
    project: text("project"),
    name: text("name"),
    slug: text("slug"),
    org: text("org"),
    repoUrl: text("repo-url"),
    replace: context.options.replace === true,
  };
  if (options.project !== undefined && hasCreateOptions(options)) {
    throw usageError(
      "--project links an existing Project; it cannot be combined with --name, --slug, --org or --repo-url.",
    );
  }
  if ((options.name === undefined) !== (options.slug === undefined)) {
    throw usageError("To override the directory defaults, supply both --name and --slug.");
  }
  if (options.project !== undefined && !idSchema.safeParse(options.project).success) {
    throw usageError("--project must be a Project id (a uuid).");
  }
  if (options.org !== undefined && !idSchema.safeParse(options.org).success) {
    throw usageError("--org must be an organization id (a uuid).", "See 'hivemind whoami'.");
  }
  if (options.name !== undefined && !projectNameSchema.safeParse(options.name).success) {
    throw usageError("--name must be 1 to 120 characters without control characters.");
  }
  if (options.slug !== undefined && !projectSlugSchema.safeParse(options.slug).success) {
    throw usageError(
      "--slug must be 1 to 63 lowercase letters, digits and hyphens, not starting or ending with a hyphen.",
    );
  }
  if (options.repoUrl !== undefined && !validRepoUrl(options.repoUrl)) {
    throw usageError(
      "--repo-url must be an https, http, ssh or git URL (or user@host:path) without credentials.",
    );
  }
  return options;
}

async function chooseOrganization(context: CommandContext, api: HivemindApi): Promise<string> {
  const { items } = await api.listOrganizations({ limit: LIST_LIMIT });
  if (items.length === 0) {
    throw new CliError("NOT_FOUND", "You are not a member of any organization.");
  }
  if (items.length === 1) {
    const only = items[0] as (typeof items)[number];
    context.report.info(`Using organization ${only.name} (${only.slug}).`);
    return only.id;
  }
  return context.prompt.select(
    "Which organization should own the Project?",
    items.map((org) => ({ label: `${org.name} (${org.slug}, ${org.role})`, value: org.id })),
    {
      nonInteractiveHint: `You belong to ${items.length} organizations; pass --org <id> (see 'hivemind whoami').`,
    },
  );
}

function directoryProject(dir: string) {
  const name = basename(dir).trim();
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  if (!projectNameSchema.safeParse(name).success || !projectSlugSchema.safeParse(slug).success) {
    throw usageError(
      "Cannot derive a valid Project name and slug from this directory.",
      "Specify both with 'hivemind init --name <name> --slug <slug>'.",
    );
  }
  return { name, slug };
}

async function resolveProject(
  context: CommandContext,
  api: HivemindApi,
  principal: ApiPrincipal,
  options: InitOptions,
  bindingDir: string,
  existing: string | null,
): Promise<{ project: ApiProject; created: boolean }> {
  if (principal.kind === "projectKey") {
    if (hasCreateOptions(options)) {
      throw new CliError("FORBIDDEN", "A Project key cannot create Projects.", {
        hint: `It can only link its own Project: hivemind init --project ${principal.projectId}`,
      });
    }
    return {
      project: await api.getProject(options.project ?? principal.projectId),
      created: false,
    };
  }
  if (options.project !== undefined) {
    return { project: await api.getProject(options.project), created: false };
  }
  if (existing !== null && !options.replace && !hasCreateOptions(options)) {
    return { project: await api.getProject(existing), created: false };
  }

  const { name, slug } =
    options.name !== undefined && options.slug !== undefined
      ? { name: options.name, slug: options.slug }
      : directoryProject(bindingDir);
  const organizationId = options.org ?? (await chooseOrganization(context, api));
  if (existing !== null && !options.replace) {
    let bound: ApiProject | null = null;
    try {
      bound = await api.getProject(existing);
    } catch (error) {
      if (!isCliError(error) || error.code !== "NOT_FOUND") throw error;
    }
    if (!bound || bound.organizationId !== organizationId || bound.slug !== slug) {
      throw new CliError(
        "CONFLICT",
        `${join(bindingDir, CONFIG_FILENAME)} is already bound to Project ${existing}.`,
        { hint: "Pass --replace to bind this repository to a different Project." },
      );
    }
  }
  let repoUrl = options.repoUrl;
  if (repoUrl === undefined) {
    const derived = await gitOriginUrl(bindingDir, context.env);
    if (derived !== null && validRepoUrl(derived)) repoUrl = derived;
    else if (derived !== null) {
      context.report.info(
        "Not recording the 'origin' remote as the repo URL: it has credentials or an unsupported form.",
      );
    }
  }
  let result: Awaited<ReturnType<HivemindApi["createProject"]>>;
  try {
    result = await api.createProject({
      organizationId,
      name,
      slug,
      repoUrl,
    });
  } catch (error) {
    if (isCliError(error) && isUncertainOutcome(error)) {
      throw new CliError(error.code, error.message, {
        hint: `The Project may have been created anyway. Rerun the same command with --org ${organizationId}: it reuses that Project instead of creating a second one.`,
        cause: error,
      });
    }
    throw error;
  }
  return { project: result.project, created: result.created };
}

async function offerHooks(context: CommandContext, binding: DiscoveredConfig) {
  const selected = await context.prompt.selectMany(
    "Install hooks for automatic Session reporting?",
    harnessNames.map((name) => {
      const harness = harnesses[name];
      return { label: `${harness.label} (${harness.path})`, value: harness };
    }),
  );
  let failure: CliError | undefined;
  for (const harness of selected) {
    try {
      const result = await manageHarness(context, harness, "install", binding);
      for (const line of result.human) context.report.info(line);
    } catch (error) {
      if (!isCliError(error)) throw error;
      failure ??= error;
      context.report.warn(
        `${harness.label}: ${error.message} Retry with 'hivemind harness install ${harness.name}'.`,
      );
    }
  }
  if (failure) {
    throw new CliError(
      failure.code,
      "Wrote .hivemind.json, but some hooks could not be installed.",
      { cause: failure },
    );
  }
}

export const init: CommandDefinition = {
  name: "init",
  summary: "Bind this repository to a Project (writes .hivemind.json)",
  description: [
    "Creates a Project named after the git worktree root (current directory",
    "outside git). The slug uses lowercase letters, digits and hyphens. Pass",
    "--name and --slug together to override both. A matching Project in the",
    "same organization is reused. --repo-url defaults to a safe 'origin' URL.",
    "",
    "If you belong to several organizations, choose one at the prompt or pass",
    "--org <id> (required without a terminal). To share a Project across",
    "repositories, use --project <id> instead.",
    "",
    "After writing the binding, interactive runs offer to install hooks for",
    "one or more harnesses. Press Enter to skip. --json skips this prompt.",
    "",
    "Commit .hivemind.json at the worktree root. It holds only the Project id.",
    "Running init again without flags keeps the existing binding. Changing it",
    "requires --replace or you get CONFLICT (exit 2). If the Project was created but",
    "the file could not be written, the error names the Project id: rerun with",
    "--project <id>. A Project key can only link its own Project.",
  ].join("\n"),
  options: {
    project: { type: "string", valueName: "id", description: "Link this existing Project" },
    name: { type: "string", valueName: "name", description: "Name of a Project to create" },
    slug: {
      type: "string",
      valueName: "slug",
      description: "Slug of a Project to create (lowercase, digits, hyphens)",
    },
    org: {
      type: "string",
      valueName: "id",
      description: "Organization for a new Project (default: your only one, or a prompt)",
    },
    "repo-url": {
      type: "string",
      valueName: "url",
      description: "Repository URL for a new Project (default: the 'origin' remote)",
    },
    replace: {
      type: "boolean",
      description: "Replace a .hivemind.json that binds a different Project",
    },
  },
  examples: [
    "hivemind init",
    "hivemind init --name 'Web app' --slug web-app",
    "hivemind init --project 9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d",
    "hivemind init --project 9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d --replace",
  ],
  async run(context) {
    const options = readOptions(context);
    const dir = await bindingDirFor({ cwd: context.cwd });

    let existing: string | null = null;
    try {
      const current = await readConfigFile(join(dir, CONFIG_FILENAME));
      if (current.found) existing = current.config.projectId;
    } catch (error) {
      if (!options.replace) throw error;
    }

    const api = await context.api();
    const principal = await api.me();
    const { project, created } = await resolveProject(
      context,
      api,
      principal,
      options,
      dir,
      existing,
    );

    let written: ConfigWriteResult;
    try {
      written = await writeProjectConfig({ dir, projectId: project.id, replace: options.replace });
    } catch (error) {
      const state = created ? "was created on the server" : "exists on the server";
      const rerun = `hivemind init --project ${project.id}${isCliError(error) && error.code === "CONFLICT" ? " --replace" : ""}`;
      const code = isCliError(error) ? error.code : CLI_ERROR_CODES.io;
      const detail = error instanceof Error ? error.message : String(error);
      throw new CliError(code, `${detail} Project ${project.id} ${state}.`, {
        hint: `Once the file can be written, run '${rerun}' to finish.`,
        cause: error,
      });
    }

    const verb = created ? "Created" : "Using";
    const human = [`${verb} Project ${project.name} (${project.slug}, ${project.id}).`];
    if (written.status === "unchanged")
      human.push(`${written.path} already binds it; nothing changed.`);
    else {
      human.push(
        `${written.status === "created" ? "Wrote" : "Replaced"} ${written.path}. Commit it so others use the same Project.`,
      );
    }
    if (written.status !== "unchanged" && !context.json && context.prompt.available) {
      context.report.info(`Bound ${dir} to Project ${project.name}.`);
      await offerHooks(context, { dir, ...written });
    }
    const data: InitData = {
      project,
      created,
      config: { path: written.path, status: written.status },
    };
    return { data, human };
  },
};
