import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import type { CommandContext } from "../command.ts";
import { readFileNoFollow } from "../fs-safe.ts";

const settingsSchema = z.looseObject({
  disableAllHooks: z.boolean().optional(),
  allowManagedHooksOnly: z.boolean().optional(),
});

const managedSettings =
  process.platform === "darwin"
    ? "/Library/Application Support/ClaudeCode/managed-settings.json"
    : "/etc/claude-code/managed-settings.json";

async function layer(path: string) {
  const bytes = await readFileNoFollow(path, { maxBytes: 1024 * 1024 });
  return bytes ? settingsSchema.parse(JSON.parse(bytes.toString("utf8"))) : {};
}

async function version(context: CommandContext) {
  try {
    const { stdout } = await promisify(execFile)("claude", ["--version"], {
      cwd: context.cwd,
      env: context.env,
      timeout: 3000,
      signal: context.signal,
    });
    return /^\S+/.exec(stdout.trim())?.[0]?.slice(0, 64) ?? null;
  } catch {
    return null;
  }
}

async function settingsState(context: CommandContext, dir: string) {
  const home = context.env.CLAUDE_CONFIG_DIR || join(context.env.HOME || homedir(), ".claude");
  try {
    const [managed, ...rest] = await Promise.all(
      [
        managedSettings,
        join(dir, ".claude", "settings.local.json"),
        join(dir, ".claude", "settings.json"),
        join(home, "settings.json"),
      ].map(layer),
    );
    const disabled = [managed, ...rest].find(
      (settings) => settings?.disableAllHooks !== undefined,
    )?.disableAllHooks;
    if (disabled) return "disabled";
    if (managed?.allowManagedHooksOnly) return "managed-only";
    return "allowed";
  } catch {
    return "unknown";
  }
}

export async function inspectClaude(context: CommandContext, dir: string) {
  const [host, hostVersion] = await Promise.all([settingsState(context, dir), version(context)]);
  return { host, version: hostVersion };
}
