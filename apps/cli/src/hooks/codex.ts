import { lstat, mkdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import type { CommandContext } from "../command.ts";
import { configDir } from "../credentials/file.ts";
import { CLI_ERROR_CODES, CliError, usageError } from "../errors.ts";
import { ensurePrivateDir, readFileNoFollow, withLock, writeFileAtomic } from "../fs-safe.ts";
import { findProjectConfig } from "../project-resolution.ts";
import { digest } from "./state.ts";

export const events = {
  SessionStart: "start",
  UserPromptSubmit: "resume",
  PostToolUse: "activity",
  Stop: "stop",
  Interrupt: "idle",
  SubagentStart: "start",
  SubagentStop: "end",
  SessionEnd: "end",
} as const;

export type CodexEvent = keyof typeof events;

export const codexCommand = 'exec hivemind harness callback codex --pid "$PPID"';

function group(event: string) {
  const timeout = event === "SessionEnd" || event === "Interrupt" ? 3 : 7;
  return { hooks: [{ type: "command", command: codexCommand, timeout }] };
}

const fileSchema = z.looseObject({
  hooks: z
    .record(
      z.string(),
      z.array(z.looseObject({ hooks: z.array(z.looseObject({ command: z.string().optional() })) })),
    )
    .optional(),
});
const fileLimit = 1024 * 1024;

async function loadHooks(dir: string) {
  const stat = await lstat(dir).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  if (stat && !stat.isDirectory()) throw usageError("Expected a real .codex directory.");
  const path = join(dir, "hooks.json");
  const bytes = await readFileNoFollow(path, { maxBytes: fileLimit, requireOwner: true });
  if (!bytes) return { path, bytes, config: fileSchema.parse({}) };
  try {
    if (bytes.length <= fileLimit) {
      const contents = new TextDecoder("utf8", { fatal: true }).decode(bytes);
      return { path, bytes, config: fileSchema.parse(JSON.parse(contents)) };
    }
  } catch {}
  throw usageError(
    "Cannot safely edit .codex/hooks.json. Check its JSON, hook groups and 1 MiB limit.",
  );
}

export async function configure(
  dir: string,
  action: "install" | "upgrade" | "uninstall" | "doctor",
  dryRun: boolean,
) {
  const folder = join(dir, ".codex");
  const inspect = async () => {
    const { path, config, bytes } = await loadHooks(folder);
    const hooks = config.hooks ?? {};
    const changes: string[] = [];
    const modified: string[] = [];
    const installed: string[] = [];
    for (const event of Object.keys(events)) {
      const groups = hooks[event] ?? [];
      const expected = group(event);
      const owned = groups.filter((item) => isDeepStrictEqual(item, expected));
      if (
        groups.some(
          (item) =>
            !owned.includes(item) &&
            item.hooks.some((h) => h.command?.includes("hivemind harness callback codex")),
        )
      ) {
        modified.push(event);
        continue;
      }
      if (owned.length) installed.push(event);
      if (action === "doctor" || (action === "uninstall" ? !owned.length : owned.length === 1))
        continue;
      const keep = groups.filter((item) => !owned.includes(item));
      if (action !== "uninstall") keep.push(expected);
      if (keep.length) hooks[event] = keep;
      else delete hooks[event];
      changes.push(event);
    }
    if (modified.length && action !== "doctor")
      throw usageError(
        "Found edited hive-mind hooks. Review them in .codex/hooks.json before retrying.",
      );
    if (changes.length && !dryRun) {
      const output = `${JSON.stringify({ ...config, hooks }, null, 2)}\n`;
      if (Buffer.byteLength(output) > fileLimit)
        throw usageError("Updated hooks would exceed 1 MiB.");
      const current = await loadHooks(folder);
      if (!isDeepStrictEqual(current.bytes, bytes))
        throw usageError("Hooks changed. Retry the command.");
      if (!Object.keys(hooks).length && Object.keys(config).length === 1) await unlink(path);
      else await writeFileAtomic(path, output, bytes ? (await lstat(path)).mode & 0o777 : 0o600);
    }
    return { changes, modified, installed };
  };
  if (dryRun || action === "doctor") return inspect();
  if (action === "uninstall" && !(await loadHooks(folder)).bytes) return inspect();
  await mkdir(folder, { recursive: true });
  await loadHooks(folder);
  return withLock(join(folder, ".hivemind.lock"), inspect);
}

const receiptSchema = z.object({
  event: z.enum(Object.keys(events) as CodexEvent[]),
  at: z.iso.datetime(),
  lastSuccess: z.iso.datetime().nullable(),
  degraded: z
    .string()
    .regex(/^[a-z-]{1,64}$/)
    .nullable(),
});
type Receipt = z.infer<typeof receiptSchema>;

export async function codexProject(context: CommandContext) {
  const binding = await findProjectConfig({ cwd: context.cwd });
  if (!binding) return null;
  const base = configDir(context.env);
  const id = digest(context.origin().origin, binding.config.projectId);
  const disabledPath = join(base, `codex-${id}.disabled`);
  const receiptPath = join(base, `codex-${digest(id, binding.dir)}.json`);
  async function receipt() {
    const bytes = await readFileNoFollow(receiptPath, {
      maxBytes: 1024,
      requireOwner: true,
      requirePrivate: true,
    });
    return bytes && receiptSchema.parse(JSON.parse(bytes.toString("utf8")));
  }
  return {
    dir: binding.dir,
    async disabled() {
      return (await readFileNoFollow(disabledPath, { maxBytes: 1 })) !== null;
    },
    async setDisabled(disabled: boolean) {
      await ensurePrivateDir(base, { create: true });
      if (disabled) await writeFileAtomic(disabledPath, "1", 0o600);
      else await unlink(disabledPath);
    },
    receipt,
    async report(event: CodexEvent, degraded: string | null, confirmed: boolean) {
      await ensurePrivateDir(base, { create: true });
      const at = new Date().toISOString();
      const lastSuccess = confirmed ? at : ((await receipt())?.lastSuccess ?? null);
      const data: Receipt = { event, at, lastSuccess, degraded };
      await writeFileAtomic(receiptPath, JSON.stringify(data), 0o600);
    },
  };
}

export function configurationError(error: unknown) {
  if (error instanceof CliError) return error;
  return new CliError(
    CLI_ERROR_CODES.io,
    "Cannot access Codex hook configuration. Check ownership, permissions and symbolic links.",
  );
}
