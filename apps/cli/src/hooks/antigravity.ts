import { lstat, mkdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import type { CommandContext } from "../command.ts";
import { CLI_ERROR_CODES, CliError, usageError } from "../errors.ts";
import { readFileNoFollow, withLock, writeFileAtomic } from "../fs-safe.ts";
import { harnessProject } from "./project.ts";

export const antigravityEvents = [
  "SessionStart",
  "PreInvocation",
  "PostToolUse",
  "PostInvocation",
  "Stop",
] as const;

export type AntigravityEvent = (typeof antigravityEvents)[number];

export const antigravityReceiptEvents = [...antigravityEvents, "ProcessExit"] as const;
export type AntigravityReceiptEvent = (typeof antigravityReceiptEvents)[number];

export const antigravityCommand = 'exec hivemind harness callback antigravity --pid "$PPID"';
const entryName = "hivemind";
const callbackMarker = "hivemind harness callback antigravity";
const fileLimit = 1024 * 1024;

function expectedEvent(event: AntigravityEvent) {
  const handler = { type: "command", command: antigravityCommand, timeout: 7 };
  if (event === "PostToolUse") return [{ matcher: "*", hooks: [handler] }];
  return [handler];
}

export function containsAntigravityCallback(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.some(containsAntigravityCallback);
  for (const [key, item] of Object.entries(value)) {
    if (key === "command" && typeof item === "string" && item.includes(callbackMarker)) return true;
    if (containsAntigravityCallback(item)) return true;
  }
  return false;
}

const fileSchema = z.record(z.string(), z.unknown());

async function loadHooks(dir: string) {
  const stat = await lstat(dir).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  if (stat && !stat.isDirectory()) throw usageError("Expected a real .agents directory.");
  const path = join(dir, "hooks.json");
  const bytes = await readFileNoFollow(path, { maxBytes: fileLimit, requireOwner: true });
  if (!bytes) return { path, bytes, config: {} as Record<string, unknown> };
  try {
    if (bytes.length <= fileLimit) {
      const contents = new TextDecoder("utf8", { fatal: true }).decode(bytes);
      return { path, bytes, config: fileSchema.parse(JSON.parse(contents)) };
    }
  } catch {}
  throw usageError(
    "Cannot safely edit .agents/hooks.json. Check its JSON, hook entries and 1 MiB limit.",
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function configureAntigravity(
  dir: string,
  action: "install" | "upgrade" | "uninstall" | "doctor",
  dryRun: boolean,
) {
  const folder = join(dir, ".agents");
  const inspect = async () => {
    const { path, config, bytes } = await loadHooks(folder);
    const changes: string[] = [];
    const modified: string[] = [];
    const installed: string[] = [];
    let entryDisabled = false;

    for (const [name, value] of Object.entries(config)) {
      if (name !== entryName && containsAntigravityCallback(value)) modified.push(name);
    }

    const existing = config[entryName];
    const nextEntry: Record<string, unknown> = {};
    if (existing !== undefined) {
      if (!isRecord(existing)) {
        modified.push(entryName);
      } else {
        if (existing.enabled === false) entryDisabled = true;
        else if (existing.enabled !== undefined && existing.enabled !== true) {
          modified.push(entryName);
        }
        const allowed = new Set<string>(["enabled", ...antigravityEvents]);
        for (const key of Object.keys(existing)) {
          if (!allowed.has(key)) modified.push(`${entryName}.${key}`);
        }
        for (const event of antigravityEvents) {
          const current = existing[event];
          if (current === undefined) continue;
          if (isDeepStrictEqual(current, expectedEvent(event))) {
            installed.push(event);
            nextEntry[event] = current;
          } else {
            modified.push(event);
          }
        }
      }
    }

    if ((modified.length || entryDisabled) && action !== "doctor") {
      throw usageError(
        "Found edited hive-mind hooks. Review them in .agents/hooks.json before retrying.",
      );
    }

    if (action === "install" || action === "upgrade") {
      for (const event of antigravityEvents) {
        if (nextEntry[event] !== undefined) continue;
        nextEntry[event] = expectedEvent(event);
        changes.push(event);
      }
      if (changes.length && !dryRun) {
        const updated = { ...config, [entryName]: nextEntry };
        const output = `${JSON.stringify(updated, null, 2)}\n`;
        if (Buffer.byteLength(output) > fileLimit)
          throw usageError("Updated hooks would exceed 1 MiB.");
        const current = await loadHooks(folder);
        if (!isDeepStrictEqual(current.bytes, bytes))
          throw usageError("Hooks changed. Retry the command.");
        await writeFileAtomic(path, output, bytes ? (await lstat(path)).mode & 0o777 : 0o600);
      }
    } else if (action === "uninstall" && existing !== undefined) {
      changes.push(...(installed.length ? installed : [entryName]));
      if (!dryRun) {
        const remaining = { ...config };
        delete remaining[entryName];
        const current = await loadHooks(folder);
        if (!isDeepStrictEqual(current.bytes, bytes))
          throw usageError("Hooks changed. Retry the command.");
        if (!Object.keys(remaining).length) await unlink(path);
        else {
          const output = `${JSON.stringify(remaining, null, 2)}\n`;
          await writeFileAtomic(path, output, bytes ? (await lstat(path)).mode & 0o777 : 0o600);
        }
      }
    }

    return { changes, modified, installed, entryDisabled };
  };
  if (dryRun || action === "doctor") return inspect();
  if (action === "uninstall" && !(await loadHooks(folder)).bytes) return inspect();
  await mkdir(folder, { recursive: true });
  await loadHooks(folder);
  return withLock(join(folder, ".hivemind.lock"), inspect);
}

export function antigravityProject(context: CommandContext) {
  return harnessProject(context, "antigravity", antigravityReceiptEvents);
}

export function antigravityConfigurationError(error: unknown) {
  if (error instanceof CliError) return error;
  return new CliError(
    CLI_ERROR_CODES.io,
    "Cannot access Antigravity hook configuration. Check ownership, permissions and symbolic links.",
  );
}
