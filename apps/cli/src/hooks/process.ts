import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { BUILD_TARGET } from "../build-info.ts";
import type { CommandContext } from "../command.ts";
import { digest } from "./state.ts";

export async function processBirth(pid: number): Promise<string | null> {
  try {
    if (process.platform === "linux") {
      const stat = await readFile(`/proc/${pid}/stat`, "utf8");
      const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      if (!fields[19] || fields[0] === "Z" || fields[0] === "X") return null;
      return digest(pid, fields[19], await readFile("/proc/sys/kernel/random/boot_id", "utf8"));
    }
    const { stdout } = await promisify(execFile)(
      "/bin/ps",
      ["-p", String(pid), "-o", "stat=,lstart="],
      { env: { LC_ALL: "C" }, timeout: 500 },
    );
    const line = stdout.trim();
    return !line || line.startsWith("Z") ? null : digest(pid, line.replace(/^\S+\s+/, ""));
  } catch {
    return null;
  }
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
