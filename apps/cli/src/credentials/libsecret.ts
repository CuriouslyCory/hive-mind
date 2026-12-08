import { spawn } from "node:child_process";
import {
  type CredentialFailure,
  type CredentialStore,
  DEFAULT_SERVICE,
  type DeleteResult,
  failure,
  type GetResult,
  type SetResult,
} from "./types.ts";

export interface LibsecretStoreOptions {
  service?: string;
  command?: string;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
}

export const DEFAULT_LIBSECRET_TIMEOUT_MS = 5_000;

const MAX_OUTPUT_BYTES = 64 * 1024;

const NO_SERVICE_PATTERNS = [
  /org\.freedesktop\.secrets/i,
  /cannot autolaunch d-?bus/i,
  /DBUS_SESSION_BUS_ADDRESS/,
  /could not connect/i,
  /failed to connect/i,
  /not provided by any \.service files/i,
  /Object does not exist at path/i,
  /locked collection/i,
];

type RunOutcome =
  | { kind: "exit"; code: number | null; stdout: string; stderr: string }
  | { kind: "missing" }
  | { kind: "timeout" }
  | { kind: "spawn-error"; message: string }
  | { kind: "overflow" };

export function runBounded(
  command: string,
  args: readonly string[],
  options: { stdin?: string; timeoutMs: number; env: NodeJS.ProcessEnv },
): Promise<RunOutcome> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (outcome: RunOutcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(outcome);
    };

    const child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"], env: options.env });

    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      child.stdout.destroy();
      child.stderr.destroy();
      finish({ kind: "timeout" });
    }, options.timeoutMs);

    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let bytes = 0;
    const collect = (sink: Buffer[]) => (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > MAX_OUTPUT_BYTES) {
        child.kill("SIGKILL");
        finish({ kind: "overflow" });
        return;
      }
      sink.push(chunk);
    };
    child.stdout.on("data", collect(stdout));
    child.stderr.on("data", collect(stderr));

    child.on("error", (error: NodeJS.ErrnoException) => {
      finish(
        error.code === "ENOENT"
          ? { kind: "missing" }
          : { kind: "spawn-error", message: error.message },
      );
    });
    child.on("close", (code) => {
      finish({
        kind: "exit",
        code,
        stdout: Buffer.concat(stdout).toString("utf8"),
        stderr: Buffer.concat(stderr).toString("utf8"),
      });
    });

    child.stdin.on("error", () => {});
    child.stdin.end(options.stdin ?? "");
  });
}

function childEnv(): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith("HIVEMIND_")),
  );
}

export function createLibsecretStore(options: LibsecretStoreOptions = {}): CredentialStore {
  const service = options.service ?? DEFAULT_SERVICE;
  const command = options.command ?? "secret-tool";
  const timeoutMs = options.timeoutMs ?? DEFAULT_LIBSECRET_TIMEOUT_MS;
  const env = options.env ?? childEnv();
  const attributes = (origin: string) => ["service", service, "origin", origin];

  const run = (args: string[], stdin?: string) =>
    runBounded(command, args, { stdin, timeoutMs, env });

  const toFailure = (outcome: RunOutcome, action: string): CredentialFailure | null => {
    switch (outcome.kind) {
      case "missing":
        return failure("unavailable", `${command} is not installed or not on PATH`);
      case "timeout":
        return failure("timeout", `${command} ${action} did not finish within ${timeoutMs} ms`);
      case "spawn-error":
        return failure("error", `could not run ${command}: ${outcome.message}`);
      case "overflow":
        return failure("error", `${command} ${action} produced unexpectedly large output`);
      case "exit": {
        if (outcome.code === 0) return null;
        const detail = outcome.stderr.trim();
        if (NO_SERVICE_PATTERNS.some((pattern) => pattern.test(detail))) {
          return failure("unavailable", `no Secret Service available: ${detail}`);
        }
        return failure(
          "error",
          `${command} ${action} exited with ${outcome.code}${detail ? `: ${detail}` : ""}`,
        );
      }
    }
  };

  const get = async (origin: string): Promise<GetResult | CredentialFailure> => {
    const outcome = await run(["lookup", ...attributes(origin)]);
    if (outcome.kind === "exit" && outcome.code === 1 && outcome.stderr.trim() === "") {
      return { ok: true, found: false };
    }
    const failed = toFailure(outcome, "lookup");
    if (failed) return failed;
    if (outcome.kind !== "exit") return failure("error", "unexpected secret-tool outcome");
    const secret = outcome.stdout.replace(/\n$/, "");
    return secret === "" ? { ok: true, found: false } : { ok: true, found: true, secret };
  };

  const set = async (origin: string, secret: string): Promise<SetResult | CredentialFailure> => {
    const label = `--label=hivemind login (${origin})`;
    const outcome = await run(["store", label, ...attributes(origin)], secret);
    return toFailure(outcome, "store") ?? { ok: true };
  };

  const remove = async (origin: string): Promise<DeleteResult | CredentialFailure> => {
    const existing = await get(origin);
    if (!existing.ok) return existing;
    if (!existing.found) return { ok: true, deleted: false };
    const outcome = await run(["clear", ...attributes(origin)]);
    if (outcome.kind === "exit" && outcome.code === 1 && outcome.stderr.trim() === "") {
      return { ok: true, deleted: false };
    }
    return toFailure(outcome, "clear") ?? { ok: true, deleted: true };
  };

  return { id: "libsecret", promptCapable: true, get, set, delete: remove };
}
