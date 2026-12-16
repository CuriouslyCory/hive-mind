import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { BUILD_TARGET } from "../build-info.ts";
import type { CommandContext } from "../command.ts";
import { digest } from "./state.ts";

export type ProcessBirthInspection =
  | { state: "alive"; birth: string }
  | { state: "exited" }
  | { state: "unknown" };

export async function inspectProcessBirth(pid: number): Promise<ProcessBirthInspection> {
  if (process.platform === "linux") {
    try {
      const stat = await readFile(`/proc/${pid}/stat`, "utf8");
      const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      if (!fields[19] || fields[0] === "Z" || fields[0] === "X") return { state: "exited" };
      const bootId = await readFile("/proc/sys/kernel/random/boot_id", "utf8");
      return { state: "alive", birth: digest(pid, fields[19], bootId) };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      return code === "ENOENT" || code === "ESRCH" ? { state: "exited" } : { state: "unknown" };
    }
  }
  try {
    const { stdout } = await promisify(execFile)(
      "/bin/ps",
      ["-p", String(pid), "-o", "stat=,lstart="],
      { env: { LC_ALL: "C" }, timeout: 500 },
    );
    const line = stdout.trim();
    if (!line || line.startsWith("Z")) return { state: "exited" };
    return { state: "alive", birth: digest(pid, line.replace(/^\S+\s+/, "")) };
  } catch (error) {
    const err = error as {
      code?: unknown;
      killed?: boolean;
      signal?: string | null;
      stdout?: string;
    };
    if (!err.killed && !err.signal && err.code === 1 && !(err.stdout ?? "").trim()) {
      return { state: "exited" };
    }
    return { state: "unknown" };
  }
}

export async function processBirth(pid: number): Promise<string | null> {
  const inspected = await inspectProcessBirth(pid);
  return inspected.state === "alive" ? inspected.birth : null;
}

export async function launchWorker(context: CommandContext, key: string, cwd: string) {
  const args = ["hook", "--watch", key, "--server", context.origin().origin];
  if (BUILD_TARGET === "node") args.unshift(fileURLToPath(new URL("../index.ts", import.meta.url)));
  const {
    HOME,
    PATH,
    XDG_CONFIG_HOME,
    GH_CONFIG_DIR,
    GH_TOKEN,
    GITHUB_TOKEN,
    HIVEMIND_TOKEN,
    NODE_EXTRA_CA_CERTS,
    SSL_CERT_FILE,
  } = context.env;
  const child = spawn(process.execPath, args, {
    cwd,
    env: {
      HOME,
      PATH,
      XDG_CONFIG_HOME,
      GH_CONFIG_DIR,
      GH_TOKEN,
      GITHUB_TOKEN,
      HIVEMIND_TOKEN,
      NODE_EXTRA_CA_CERTS,
      SSL_CERT_FILE,
    },
    detached: true,
    stdio: "ignore",
  });
  await once(child, "spawn");
  child.unref();
  if (!child.pid) throw new Error("Helper unavailable");
  return child.pid;
}
