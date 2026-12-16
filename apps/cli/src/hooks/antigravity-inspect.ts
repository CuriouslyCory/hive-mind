import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import type { CommandContext } from "../command.ts";
import { readFileNoFollow } from "../fs-safe.ts";
import { containsAntigravityCallback } from "./antigravity.ts";

const execFileAsync = promisify(execFile);
const versionPattern = /^[0-9A-Za-z._+-]{1,32}$/;

async function hasGlobalDuplicate(context: CommandContext): Promise<boolean> {
  const home = context.env.HOME;
  if (!home) return false;
  try {
    const bytes = await readFileNoFollow(join(home, ".gemini", "config", "hooks.json"), {
      maxBytes: 1024 * 1024,
      requireOwner: true,
    });
    if (!bytes) return false;
    return containsAntigravityCallback(
      JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(bytes)),
    );
  } catch {
    return false;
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
  cliVersion: string | null;
}

export async function inspectAntigravity(
  context: CommandContext,
  dir: string,
  entryDisabled: boolean,
): Promise<AntigravityHostInspection> {
  if (entryDisabled) return { host: "disabled", cliVersion: null };
  if (await hasGlobalDuplicate(context)) return { host: "duplicate", cliVersion: null };
  const cliVersion = await detectCliVersion(context, dir);
  return { host: cliVersion ? "detected" : "missing", cliVersion };
}
