import { createHash, randomBytes } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

declare const HIVEMIND_BUILD_TARGET: string;

export interface KeyringEntry {
  setPassword(password: string): void;
  getPassword(): string | null | undefined;
  deleteCredential(): boolean;
}

export interface KeyringBinding {
  Entry: new (service: string, account: string) => KeyringEntry;
}

export function nativeExtractDir(home: string = homedir()): string {
  return join(home, "Library", "Caches", "hivemind", "native");
}

export function embeddedAddonPath(): string | null {
  if (typeof HIVEMIND_BUILD_TARGET === "string" && HIVEMIND_BUILD_TARGET === "bun-darwin-arm64") {
    return (require("./keychain-addon-darwin-arm64.ts") as { default: string }).default;
  }
  if (typeof HIVEMIND_BUILD_TARGET === "string" && HIVEMIND_BUILD_TARGET === "bun-darwin-x64") {
    return (require("./keychain-addon-darwin-x64.ts") as { default: string }).default;
  }
  return null;
}

function ownedByMe(uid: number): boolean {
  const me = process.geteuid?.();
  return me === undefined || uid === me;
}

export function materializeAddon(bytes: Buffer, dir: string = nativeExtractDir()): string {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stats = lstatSync(dir);
  if (!stats.isDirectory() || !ownedByMe(stats.uid) || (stats.mode & 0o077) !== 0) {
    throw new Error(`${dir} must be a directory owned by you with mode 0700`);
  }
  const name = `keyring-${createHash("sha256").update(bytes).digest("hex")}.node`;
  const path = join(dir, name);
  if (isExactCopy(path, bytes)) return path;

  const scratch = join(dir, `.${name}.${randomBytes(8).toString("hex")}`);
  try {
    writeFileSync(scratch, bytes, { mode: 0o600, flag: "wx" });
    renameSync(scratch, path);
  } finally {
    rmSync(scratch, { force: true });
  }
  return path;
}

function isExactCopy(path: string, bytes: Buffer): boolean {
  let stats: ReturnType<typeof lstatSync>;
  try {
    stats = lstatSync(path);
  } catch {
    return false;
  }
  return (
    stats.isFile() &&
    ownedByMe(stats.uid) &&
    (stats.mode & 0o077) === 0 &&
    stats.size === bytes.length &&
    readFileSync(path).equals(bytes)
  );
}

export function loadKeyringBinding(): KeyringBinding | null {
  const embedded = embeddedAddonPath();
  if (embedded === null) return null;
  const addon = { exports: {} };
  process.dlopen(addon, materializeAddon(readFileSync(embedded)));
  return addon.exports as KeyringBinding;
}
