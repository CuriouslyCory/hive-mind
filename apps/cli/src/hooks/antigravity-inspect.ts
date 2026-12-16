import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import type { CommandContext } from "../command.ts";
import { readFileNoFollow } from "../fs-safe.ts";
import { containsAntigravityCallback } from "./antigravity.ts";

const execFileAsync = promisify(execFile);
const versionPattern = /^[0-9A-Za-z._+-]{1,32}$/;
const fileLimit = 1024 * 1024;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function inspectGlobalHooks(
  context: CommandContext,
): Promise<"none" | "duplicate" | "unchecked"> {
  const home = context.env.HOME;
  if (!home) return "none";
  try {
    const bytes = await readFileNoFollow(join(home, ".gemini", "config", "hooks.json"), {
      maxBytes: fileLimit,
      requireOwner: true,
    });
    if (!bytes) return "none";
    if (bytes.length > fileLimit) return "unchecked";
    const parsed: unknown = JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(bytes));
    if (!isRecord(parsed)) return "unchecked";
    for (const entry of Object.values(parsed)) {
      if (isRecord(entry) && entry.enabled === false) continue;
      if (containsAntigravityCallback(entry)) return "duplicate";
    }
    return "none";
  } catch {
    return "unchecked";
  }
}

async function detectCliVersion(context: CommandContext, dir: string): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync("agy", ["--version"], {
      cwd: dir,
      env: context.env,
      timeout: 2000,
      signal: context.signal,
    });
    const line = stdout.trim().split(/\r?\n/, 1)[0]?.trim() ?? "";
    return versionPattern.test(line) ? line : null;
  } catch {
    return null;
  }
}

export interface AntigravityHostInspection {
  host: "disabled" | "duplicate" | "detected" | "missing";
  version: string | null;
  extraLimitations: string[];
}

export async function inspectAntigravity(
  context: CommandContext,
  dir: string,
  entryDisabled: boolean,
): Promise<AntigravityHostInspection> {
  if (entryDisabled) return { host: "disabled", version: null, extraLimitations: [] };
  const [globalStatus, version] = await Promise.all([
    inspectGlobalHooks(context),
    detectCliVersion(context, dir),
  ]);
  if (globalStatus === "duplicate") return { host: "duplicate", version, extraLimitations: [] };
  const extraLimitations =
    globalStatus === "unchecked"
      ? [
          "Could not inspect ~/.gemini/config/hooks.json for duplicate hooks; verify its permissions, size and JSON.",
        ]
      : [];
  return { host: version ? "detected" : "missing", version, extraLimitations };
}
