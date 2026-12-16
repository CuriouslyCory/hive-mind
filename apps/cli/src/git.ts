import { execFile } from "node:child_process";
import {
  compareTouchedPaths,
  gitBranchSchema,
  gitCommitSchema,
  isTouchedPath,
  MAX_COLLECTION_PATHS,
} from "@hivemind/contract";
import type { Env } from "./command.ts";

const GIT_TIMEOUT_MS = 30_000;
const MAX_STATUS_BYTES = 32 * 1024 * 1024;
const MAX_SMALL_OUTPUT_BYTES = 64 * 1024;

export interface GitRunResult {
  ok: boolean;
  stdout: Buffer;
  failure: string | null;
}

export function runGit(
  args: readonly string[],
  options: { cwd: string; env: Env; maxBytes?: number; signal?: AbortSignal },
): Promise<GitRunResult> {
  return new Promise((resolveResult) => {
    execFile(
      "git",
      ["--no-optional-locks", ...args],
      {
        cwd: options.cwd,
        encoding: "buffer",
        timeout: GIT_TIMEOUT_MS,
        signal: options.signal,
        maxBuffer: options.maxBytes ?? MAX_SMALL_OUTPUT_BYTES,
        env: {
          PATH: options.env.PATH,
          HOME: options.env.HOME,
          GIT_TERMINAL_PROMPT: "0",
          LC_ALL: "C",
        },
        windowsHide: true,
      },
      (error, stdout) => {
        if (error) {
          const code = (error as NodeJS.ErrnoException & { code?: unknown }).code;
          const failure =
            code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER"
              ? "maxBuffer"
              : error.killed
                ? "timeout"
                : typeof code === "number"
                  ? `exit ${code}`
                  : String(code ?? error.message);
          resolveResult({ ok: false, stdout: Buffer.from(stdout ?? []), failure });
          return;
        }
        resolveResult({ ok: true, stdout, failure: null });
      },
    );
  });
}

const utf8 = new TextDecoder("utf-8", { fatal: true });

function singleLine(stdout: Buffer): string | null {
  let text: string;
  try {
    text = utf8.decode(stdout);
  } catch {
    return null;
  }
  text = text.replace(/\n$/, "");
  return text === "" || text.includes("\n") ? null : text;
}

export async function gitWorktreeRoot(
  cwd: string,
  env: Env,
  signal?: AbortSignal,
): Promise<string | null> {
  const result = await runGit(["rev-parse", "--show-toplevel"], { cwd, env, signal });
  return result.ok ? singleLine(result.stdout) : null;
}

export interface GitMetadata {
  root: string | null;
  branch: string | null;
  commit: string | null;
}

export async function gitMetadata(cwd: string, env: Env): Promise<GitMetadata> {
  const root = await gitWorktreeRoot(cwd, env);
  if (root === null) return { root: null, branch: null, commit: null };
  const [branch, commit] = await Promise.all([
    runGit(["symbolic-ref", "--quiet", "--short", "HEAD"], { cwd, env }),
    runGit(["rev-parse", "--quiet", "--verify", "HEAD^{commit}"], { cwd, env }),
  ]);
  const branchName = branch.ok ? singleLine(branch.stdout) : null;
  const hash = commit.ok ? singleLine(commit.stdout) : null;
  return {
    root,
    branch:
      branchName !== null && gitBranchSchema.safeParse(branchName).success ? branchName : null,
    commit: hash !== null && gitCommitSchema.safeParse(hash).success ? hash : null,
  };
}

export interface ParsedStatus {
  paths: string[];
  undecodable: number;
}

export function parsePorcelainZ(stdout: Uint8Array): ParsedStatus {
  const names: Uint8Array[] = [];
  let start = 0;
  let expectSource = false;
  for (let index = 0; index < stdout.length; index++) {
    if (stdout[index] !== 0) continue;
    const field = stdout.subarray(start, index);
    start = index + 1;
    if (expectSource) {
      names.push(field);
      expectSource = false;
      continue;
    }
    if (field.length < 4 || field[2] !== 0x20) continue;
    const x = String.fromCharCode(field[0] ?? 0);
    const y = String.fromCharCode(field[1] ?? 0);
    names.push(field.subarray(3));
    expectSource = "RC".includes(x) || "RC".includes(y);
  }
  const paths = new Set<string>();
  let undecodable = 0;
  for (const name of names) {
    try {
      paths.add(utf8.decode(name).replace(/(?<=.)\/$/, ""));
    } catch {
      undecodable++;
    }
  }
  return { paths: [...paths], undecodable };
}

export interface TouchedPathSelection {
  paths: string[];
  omittedPathCount: number;
}

export function selectTouchedPaths(parsed: ParsedStatus): TouchedPathSelection {
  const valid = parsed.paths.filter(isTouchedPath).sort(compareTouchedPaths);
  const invalid = parsed.paths.length - valid.length;
  const kept = valid.slice(0, MAX_COLLECTION_PATHS);
  return {
    paths: kept,
    omittedPathCount: parsed.undecodable + invalid + (valid.length - kept.length),
  };
}

export type TouchedPathsResult =
  | { available: false }
  | { available: true; root: string; selection: TouchedPathSelection }
  | { available: true; root: string; failure: string };

export async function collectTouchedPaths(
  cwd: string,
  env: Env,
  signal?: AbortSignal,
): Promise<TouchedPathsResult> {
  const root = await gitWorktreeRoot(cwd, env, signal);
  if (root === null) return { available: false };
  const status = await runGit(["status", "--porcelain=v1", "-z", "--untracked-files=all"], {
    cwd,
    env,
    maxBytes: MAX_STATUS_BYTES,
    signal,
  });
  if (!status.ok)
    return { available: true, root, failure: `git status failed (${status.failure})` };
  return { available: true, root, selection: selectTouchedPaths(parsePorcelainZ(status.stdout)) };
}

const MAX_TREE_BYTES = 32 * 1024 * 1024;

const isObjectId = (value: string) => gitCommitSchema.safeParse(value).success;

export async function gitResolveCommit(cwd: string, env: Env, rev: string): Promise<string | null> {
  const result = await runGit(
    ["rev-parse", "--verify", "--quiet", "--end-of-options", `${rev}^{commit}`],
    { cwd, env },
  );
  const hash = result.ok ? singleLine(result.stdout) : null;
  return hash !== null && gitCommitSchema.safeParse(hash).success ? hash : null;
}

export async function gitHasCommit(cwd: string, env: Env, hash: string): Promise<boolean> {
  if (!isObjectId(hash)) return false;
  return (await runGit(["cat-file", "-e", "--end-of-options", `${hash}^{commit}`], { cwd, env }))
    .ok;
}

export async function gitIsAncestor(
  cwd: string,
  env: Env,
  ancestor: string,
  descendant: string,
): Promise<boolean | null> {
  if (!isObjectId(ancestor) || !isObjectId(descendant)) return null;
  const result = await runGit(
    ["merge-base", "--is-ancestor", "--end-of-options", ancestor, descendant],
    { cwd, env },
  );
  if (result.ok) return true;
  return result.failure === "exit 1" ? false : null;
}

export interface GitTreeEntry {
  mode: string;
  type: string;
  oid: string;
  size: number | null;
  path: string;
}

export type GitTreeResult = { ok: true; entries: GitTreeEntry[] } | { ok: false; failure: string };

const lossyUtf8 = new TextDecoder("utf-8");

export async function gitListTree(
  cwd: string,
  env: Env,
  commit: string,
  directory: string,
): Promise<GitTreeResult> {
  const result = await runGit(
    ["ls-tree", "-l", "-z", "--full-tree", "--end-of-options", commit, "--", `${directory}/`],
    { cwd, env, maxBytes: MAX_TREE_BYTES },
  );
  if (!result.ok) return { ok: false, failure: result.failure ?? "unknown" };
  const entries: GitTreeEntry[] = [];
  let start = 0;
  for (let index = 0; index < result.stdout.length; index++) {
    if (result.stdout[index] !== 0) continue;
    const field = result.stdout.subarray(start, index);
    start = index + 1;
    const tab = field.indexOf(0x09);
    if (tab === -1) continue;
    const [mode, type, oid, size] = field.subarray(0, tab).toString("latin1").trim().split(/ +/);
    if (!mode || !type || !oid) continue;
    entries.push({
      mode,
      type,
      oid,
      size: size === undefined || size === "-" ? null : Number(size),
      path: lossyUtf8.decode(field.subarray(tab + 1)),
    });
  }
  return { ok: true, entries };
}

export type GitBlobResult = { ok: true; bytes: Buffer } | { ok: false; failure: string };

export async function gitReadBlob(
  cwd: string,
  env: Env,
  oid: string,
  maxBytes: number,
): Promise<GitBlobResult> {
  if (!isObjectId(oid)) return { ok: false, failure: "not an object id" };
  const result = await runGit(["cat-file", "blob", oid], { cwd, env, maxBytes });
  return result.ok
    ? { ok: true, bytes: result.stdout }
    : { ok: false, failure: result.failure ?? "unknown" };
}
