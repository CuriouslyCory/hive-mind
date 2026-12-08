import { lstat, realpath } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { CONFIG_FILENAME, type HivemindConfig, idSchema } from "@hivemind/contract";
import { readConfigFile } from "./config.ts";
import { usageError } from "./errors.ts";

export interface DiscoveredConfig {
  path: string;
  dir: string;
  config: HivemindConfig;
}

export interface DiscoveryOptions {
  cwd?: string;
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

export async function findProjectConfig(
  options: DiscoveryOptions = {},
): Promise<DiscoveredConfig | null> {
  let dir = await realpath(resolve(options.cwd ?? process.cwd()));
  for (;;) {
    const path = join(dir, CONFIG_FILENAME);
    const result = await readConfigFile(path);
    if (result.found) return { path, dir, config: result.config };
    if (await exists(join(dir, ".git"))) return null;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

export async function bindingDirFor(options: DiscoveryOptions = {}): Promise<string> {
  const start = await realpath(resolve(options.cwd ?? process.cwd()));
  let dir = start;
  for (;;) {
    if (await exists(join(dir, ".git"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return start;
    dir = parent;
  }
}

export type ProjectIdSource = "flag" | "config";

export interface ResolvedProjectId {
  projectId: string;
  source: ProjectIdSource;
  configPath: string | null;
}

export async function resolveProjectId(options: {
  flag: string | undefined;
  cwd: string;
}): Promise<ResolvedProjectId> {
  if (options.flag !== undefined) {
    if (!idSchema.safeParse(options.flag).success) {
      throw usageError("--project must be a Project id (a uuid).");
    }
    return { projectId: options.flag, source: "flag", configPath: null };
  }
  const found = await findProjectConfig({ cwd: options.cwd });
  if (!found) {
    throw usageError(
      "No Project: this directory has no .hivemind.json and --project was not given.",
      "Pass --project <id>, or run 'hivemind init' in the repository first.",
    );
  }
  return { projectId: found.config.projectId, source: "config", configPath: found.path };
}
