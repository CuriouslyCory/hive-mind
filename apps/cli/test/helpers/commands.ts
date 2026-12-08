import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Clock, cancelledError } from "../../src/clock.ts";
import { COMMANDS } from "../../src/commands/index.ts";
import { createFileStore, type FileCredentialStore } from "../../src/credentials/file.ts";
import { type MemoryStore, memoryStore } from "./memory-store.ts";
import { runShell, type ShellResult } from "./shell.ts";

export interface FakeClock extends Clock {
  sleeps: number[];
  date: string;
  onSleep?: (index: number) => void;
}

export const FAKE_TODAY = "2026-10-05";

export function fakeClock(date = FAKE_TODAY): FakeClock {
  let now = 0;
  const clock: FakeClock = {
    sleeps: [],
    date,
    now: () => now,
    today: () => clock.date,
    async sleep(ms, signal) {
      clock.onSleep?.(clock.sleeps.length);
      clock.sleeps.push(ms);
      if (signal.aborted) throw cancelledError(signal.reason);
      now += ms;
    },
  };
  return clock;
}

export interface CommandHarness {
  configDir: string;
  file: FileCredentialStore;
  os: MemoryStore;
  run(argv: readonly string[], options?: Parameters<typeof runShell>[1]): Promise<ShellResult>;
  cleanup(): void;
}

export function commandHarness(): CommandHarness {
  const base = mkdtempSync(join(tmpdir(), "hivemind-commands-"));
  const configDir = join(base, "config", "hivemind");
  const file = createFileStore({ dir: configDir });
  const os = memoryStore("libsecret");
  return {
    configDir,
    file,
    os,
    run: (argv, options = {}) =>
      runShell(argv, {
        commands: COMMANDS,
        platform: "linux",
        clock: fakeClock(),
        openUrl: async () => false,
        ...options,
        credentialOptions: {
          file,
          factories: { libsecret: () => os, keychain: () => os },
          ...options.credentialOptions,
        },
      }),
    cleanup: () => rmSync(base, { recursive: true, force: true }),
  };
}
