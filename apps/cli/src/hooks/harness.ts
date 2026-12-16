import { appendFile, lstat, mkdir, unlink } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import type { CommandContext } from "../command.ts";
import { configDir } from "../credentials/file.ts";
import { CLI_ERROR_CODES, CliError, usageError } from "../errors.ts";
import { ensurePrivateDir, readFileNoFollow, withLock, writeFileAtomic } from "../fs-safe.ts";
import { type DiscoveredConfig, findProjectConfig } from "../project-resolution.ts";
import { configureAntigravity } from "./antigravity.ts";
import { digest } from "./state.ts";

type Signal = "start" | "resume" | "activity" | "stop" | "idle" | "end";
type Group = { hooks: { type: "command"; command: string; timeout: number }[] };

function definition<const Name extends string, const Event extends string>(spec: {
  name: Name;
  label: string;
  folder: string;
  file: string;
  events: Record<Event, Signal>;
  extraReceiptEvents?: readonly string[];
  quick: readonly NoInfer<Event>[];
  limitations: string[];
}) {
  const command = `exec hivemind harness callback ${spec.name} --pid "$PPID"`;
  return {
    ...spec,
    command,
    path: `${spec.folder}/${spec.file}`,
    group(event: Event): Group {
      return { hooks: [{ type: "command", command, timeout: spec.quick.includes(event) ? 3 : 7 }] };
    },
  };
}

export const harnesses = {
  codex: definition({
    name: "codex",
    label: "Codex",
    folder: ".codex",
    file: "hooks.json",
    events: {
      SessionStart: "start",
      UserPromptSubmit: "resume",
      PostToolUse: "activity",
      Stop: "stop",
      Interrupt: "idle",
      SubagentStart: "start",
      SubagentStop: "end",
      SessionEnd: "end",
    },
    quick: ["SessionEnd", "Interrupt"],
    limitations: [],
  }),
  "claude-code": definition({
    name: "claude-code",
    label: "Claude Code",
    folder: ".claude",
    file: "settings.json",
    events: {
      SessionStart: "start",
      UserPromptSubmit: "resume",
      PostToolUse: "activity",
      PostToolUseFailure: "activity",
      Stop: "stop",
      StopFailure: "stop",
      Interrupt: "idle",
      SubagentStart: "start",
      SubagentStop: "end",
      SessionEnd: "end",
    },
    quick: ["Interrupt"],
    limitations: [
      "Claude Code cannot list the hooks a running session loaded. Doctor reads the settings files instead. Check /hooks in the session.",
    ],
  }),
  antigravity: definition({
    name: "antigravity",
    label: "Antigravity",
    folder: ".agents",
    file: "hooks.json",
    events: {
      SessionStart: "start",
      PreInvocation: "resume",
      PostToolUse: "activity",
      PostInvocation: "activity",
      Stop: "stop",
    },
    extraReceiptEvents: ["ProcessExit"],
    quick: [],
    limitations: [
      "Antigravity has no SessionEnd hook; Sessions end automatically after Stop when the host process exits, or expire after idle in shared app/IDE hosts.",
      "Workspace hook trust cannot be queried automatically; verify in Antigravity CLI /hooks or App/IDE Customizations > Hooks and confirm Last successful callback.",
    ],
  }),
};

export type HarnessName = keyof typeof harnesses;
export type Harness = (typeof harnesses)[HarnessName];
export const harnessNames = Object.keys(harnesses) as HarnessName[];

export function eventNames(harness: Harness) {
  return Object.keys(harness.events);
}

export function receiptEventNames(harness: Harness) {
  return [...eventNames(harness), ...(harness.extraReceiptEvents ?? [])];
}

export function signalFor(harness: Harness, event: string): Signal {
  return (harness.events as Record<string, Signal>)[event] ?? "activity";
}

function groupFor(harness: Harness, event: string) {
  return (harness.group as (event: string) => Group)(event);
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

async function loadHooks(harness: Harness, dir: string) {
  const stat = await lstat(dir).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  if (stat && !stat.isDirectory()) throw usageError(`Expected a real ${harness.folder} directory.`);
  const path = join(dir, harness.file);
  const bytes = await readFileNoFollow(path, { maxBytes: fileLimit, requireOwner: true });
  if (!bytes) return { path, bytes, config: fileSchema.parse({}) };
  try {
    if (bytes.length <= fileLimit) {
      const contents = new TextDecoder("utf8", { fatal: true }).decode(bytes);
      return { path, bytes, config: fileSchema.parse(JSON.parse(contents)) };
    }
  } catch {}
  throw usageError(
    `Cannot safely edit ${harness.path}. Check its JSON, hook groups and 1 MiB limit.`,
  );
}

export async function configure(
  harness: Harness,
  dir: string,
  action: "install" | "upgrade" | "uninstall" | "doctor",
  dryRun: boolean,
) {
  if (harness.name === "antigravity") return configureAntigravity(dir, action, dryRun);
  const folder = join(dir, harness.folder);
  const marker = `hivemind harness callback ${harness.name}`;
  const inspect = async () => {
    const { path, config, bytes } = await loadHooks(harness, folder);
    const hooks = config.hooks ?? {};
    const changes: string[] = [];
    const modified: string[] = [];
    const installed: string[] = [];
    for (const event of eventNames(harness)) {
      const groups = hooks[event] ?? [];
      const expected = groupFor(harness, event);
      const owned = groups.filter((item) => isDeepStrictEqual(item, expected));
      if (
        groups.some(
          (item) => !owned.includes(item) && item.hooks.some((h) => h.command?.includes(marker)),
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
        `Found edited hive-mind hooks. Review them in ${harness.path} before retrying.`,
      );
    if (changes.length && !dryRun) {
      const output = `${JSON.stringify({ ...config, hooks }, null, 2)}\n`;
      if (Buffer.byteLength(output) > fileLimit)
        throw usageError("Updated hooks would exceed 1 MiB.");
      const current = await loadHooks(harness, folder);
      if (!isDeepStrictEqual(current.bytes, bytes))
        throw usageError("Hooks changed. Retry the command.");
      if (!Object.keys(hooks).length && Object.keys(config).length === 1) await unlink(path);
      else await writeFileAtomic(path, output, bytes ? (await lstat(path)).mode & 0o777 : 0o600);
    }
    return { changes, modified, installed, entryDisabled: false };
  };
  if (dryRun || action === "doctor") return inspect();
  if (action === "uninstall" && !(await loadHooks(harness, folder)).bytes) return inspect();
  await mkdir(folder, { recursive: true });
  await loadHooks(harness, folder);
  return withLock(join(folder, ".hivemind.lock"), inspect);
}

export async function harnessProject(
  context: CommandContext,
  harness: Harness,
  expected?: DiscoveredConfig,
) {
  const binding = await findProjectConfig({ cwd: expected?.dir ?? context.cwd });
  if (
    expected &&
    (binding?.path !== expected.path || binding.config.projectId !== expected.config.projectId)
  ) {
    throw usageError("The Project binding changed. Check .hivemind.json before installing hooks.");
  }
  if (!binding) return null;
  const base = configDir(context.env);
  const id = digest(context.origin().origin, binding.config.projectId);
  const disabledPath = join(base, `${harness.name}-${id}.disabled`);
  const receiptPath = join(base, `${harness.name}-${digest(id, binding.dir)}.json`);
  const receiptSchema = z.object({
    event: z.enum(receiptEventNames(harness)),
    at: z.iso.datetime(),
    lastSuccess: z.iso.datetime().nullable(),
    degraded: z
      .string()
      .regex(/^[a-z-]{1,64}$/)
      .nullable(),
  });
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
    async report(event: string, degraded: string | null, confirmed: boolean) {
      await ensurePrivateDir(base, { create: true });
      const at = new Date().toISOString();
      const lastSuccess = confirmed ? at : ((await receipt())?.lastSuccess ?? null);
      const data = receiptSchema.parse({ event, at, lastSuccess, degraded });
      await writeFileAtomic(receiptPath, JSON.stringify(data), 0o600);
    },
  };
}

export async function exportSession(context: CommandContext, sessionId: string) {
  const path = context.env.CLAUDE_ENV_FILE;
  if (!path || !isAbsolute(path)) return;
  await appendFile(path, `export HIVEMIND_SESSION=${z.uuid().parse(sessionId)}\n`, {
    mode: 0o600,
  });
}

export function configurationError(error: unknown, harness: Harness) {
  if (error instanceof CliError) return error;
  return new CliError(
    CLI_ERROR_CODES.io,
    `Cannot access ${harness.label} hook configuration. Check ownership, permissions and symbolic links.`,
  );
}
