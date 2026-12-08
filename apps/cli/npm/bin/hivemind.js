#!/usr/bin/env node

import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { constants } from "node:os";
import { dirname, join } from "node:path";

const SUPPORTED = ["linux-x64", "linux-arm64", "darwin-x64", "darwin-arm64"];
const FORWARDED = ["SIGINT", "SIGTERM", "SIGHUP"];

function fail(message) {
  process.stderr.write(`hivemind: ${message}\n`);
  process.exit(1);
}

const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const platform = `${process.platform}-${process.arch}`;
if (!SUPPORTED.includes(platform)) {
  fail(`no binary for ${platform}. Supported platforms: ${SUPPORTED.join(", ")}.`);
}

const platformPackage = `${manifest.name}-${platform}`;
let binary;
try {
  const platformManifestPath = createRequire(import.meta.url).resolve(
    `${platformPackage}/package.json`,
  );
  const platformManifest = JSON.parse(readFileSync(platformManifestPath, "utf8"));
  if (platformManifest.version !== manifest.version) {
    fail(
      `${platformPackage} is ${platformManifest.version} but ${manifest.name} is ${manifest.version}. Reinstall ${manifest.name}.`,
    );
  }
  binary = join(dirname(platformManifestPath), "bin", "hivemind");
} catch (error) {
  if (error?.code !== "MODULE_NOT_FOUND") throw error;
  fail(
    `${platformPackage} is not installed. It is an optional dependency of ${manifest.name}: ` +
      "reinstall without --omit=optional or --no-optional, and do not reuse a lockfile made " +
      "without it. Linux builds need glibc; musl (Alpine) is not supported.",
  );
}

const child = spawn(binary, process.argv.slice(2), { stdio: "inherit" });

const forward = (signal) => {
  child.kill(signal);
};
for (const signal of FORWARDED) process.on(signal, forward);

child.on("error", (error) => {
  fail(`could not run ${binary}: ${error.message}`);
});

child.on("exit", (code, signal) => {
  for (const name of FORWARDED) process.off(name, forward);
  if (signal === null) {
    process.exit(code ?? 1);
  }
  if (signal === "SIGILL" && platform === "linux-x64") {
    process.stderr.write("hivemind: the binary needs a CPU with AVX2 (x86-64-v3).\n");
  }
  process.exitCode = 128 + (constants.signals[signal] ?? 0);
  process.kill(process.pid, signal);
});
