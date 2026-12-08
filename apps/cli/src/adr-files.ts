import type { Dirent } from "node:fs";
import { chmod, lstat, mkdir, readdir, realpath, rename, rm, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import {
  ADR_DIRECTORY,
  adrContentSha256,
  formatAdrNumber,
  MAX_ADR_FILE_BYTES,
  MAX_ADR_SYNC_WARNINGS,
  type ParsedAdrFile,
  parseAdrFile,
  parseAdrFileName,
  validateAdrSet,
} from "@hivemind/contract";
import type { CommandContext } from "./command.ts";
import { CLI_ERROR_CODES, CliError, usageError } from "./errors.ts";
import { readFileNoFollow, syncDir, UnsafeFileError, writeTemp } from "./fs-safe.ts";
import { gitWorktreeRoot } from "./git.ts";
import { findProjectConfig } from "./project-resolution.ts";

export interface AdrLocation {
  dir: string;
  base: string;
  directory: string;
  root: string | null;
  top: string;
  projectId: string | null;
}

function posix(path: string): string {
  return sep === "/" ? path : path.split(sep).join("/");
}

export async function locateAdrs(
  context: Pick<CommandContext, "cwd" | "env">,
  options: { binding: boolean },
): Promise<AdrLocation | null> {
  const found = await findProjectConfig({ cwd: context.cwd });
  if (!found && options.binding) {
    throw usageError(
      "No Project: this directory has no .hivemind.json.",
      "Run 'hivemind init' in the repository first.",
    );
  }
  const root = await gitWorktreeRoot(found?.dir ?? context.cwd, context.env);
  const base = found?.dir ?? root;
  if (base === null) return null;
  let below = root === null ? "" : relative(root, base);
  const outside = below.startsWith("..") || isAbsolute(below);
  if (outside) below = "";
  return {
    dir: join(base, ...ADR_DIRECTORY.split("/")),
    base,
    directory: below === "" ? ADR_DIRECTORY : `${posix(below)}/${ADR_DIRECTORY}`,
    root: outside ? null : root,
    top: outside || root === null ? base : root,
    projectId: found?.config.projectId ?? null,
  };
}

export interface AdrSource {
  fileName: string;
  path: string;
  absolute: string;
}

export function numberOfFileName(fileName: string): number | null {
  const parsed = parseAdrFileName(fileName);
  return parsed.ok ? parsed.number : null;
}

export function sourceIn(location: AdrLocation, fileName: string): AdrSource {
  return {
    fileName,
    path: `${location.directory}/${fileName}`,
    absolute: join(location.dir, fileName),
  };
}

function ioError(message: string, cause: unknown, hint?: string): CliError {
  return new CliError(CLI_ERROR_CODES.io, message, { cause, hint });
}

export async function listLocalAdrFiles(location: AdrLocation): Promise<AdrSource[]> {
  let entries: Dirent[];
  try {
    entries = await readdir(location.dir, { withFileTypes: true });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return [];
    throw ioError(`Cannot read ${location.dir}: ${(error as Error).message}`, error);
  }
  return entries
    .filter((entry) => entry.name.endsWith(".md") && !entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
    .map((name) => sourceIn(location, name));
}

export async function readLocalAdr(source: AdrSource): Promise<Buffer> {
  let bytes: Buffer | null;
  try {
    bytes = await readFileNoFollow(source.absolute, { maxBytes: MAX_ADR_FILE_BYTES });
  } catch (error) {
    if (error instanceof UnsafeFileError) throw ioError(error.message, error, error.hint);
    throw ioError(`Cannot read ${source.absolute}: ${(error as Error).message}`, error);
  }
  if (bytes === null)
    throw ioError(`${source.absolute} disappeared while it was being read.`, null);
  return bytes;
}

export interface AdrInput {
  source: AdrSource;
  bytes: Uint8Array | null;
  unread?: { code: string; message: string };
}

export interface ParsedAdrSource {
  source: AdrSource;
  bytes: Uint8Array;
  sha256: string;
  adr: ParsedAdrFile;
}

export interface AdrFileProblem {
  source: AdrSource;
  code: string;
  message: string;
}

export interface AdrNotice {
  number: number;
  path: string;
  code: string;
  message: string;
}

export interface AdrSetCheck {
  adrs: ParsedAdrSource[];
  duplicates: [number, AdrSource[]][];
  problems: AdrFileProblem[];
  warnings: AdrNotice[];
}

export async function checkAdrSet(inputs: readonly AdrInput[]): Promise<AdrSetCheck> {
  const adrs: ParsedAdrSource[] = [];
  const problems: AdrFileProblem[] = [];
  const byNumber = new Map<number, AdrSource[]>();
  for (const input of inputs) {
    const number = numberOfFileName(input.source.fileName);
    if (number !== null) byNumber.set(number, [...(byNumber.get(number) ?? []), input.source]);
    if (input.bytes === null) {
      const unread = input.unread ?? { code: "ADR_TOO_LARGE", message: "The file was not read." };
      problems.push({ source: input.source, ...unread });
      continue;
    }
    const parsed = parseAdrFile(input.source.fileName, input.bytes);
    if (!parsed.ok) {
      for (const error of parsed.errors) problems.push({ source: input.source, ...error });
      continue;
    }
    adrs.push({
      source: input.source,
      bytes: input.bytes,
      sha256: await adrContentSha256(input.bytes),
      adr: parsed.adr,
    });
  }
  const duplicates = [...byNumber.entries()]
    .filter(([, sources]) => sources.length > 1)
    .sort(([a], [b]) => a - b);

  const pathOf = new Map(adrs.map((item) => [item.adr.number, item.source.path]));
  const warnings: AdrNotice[] = [];
  for (const item of adrs) {
    for (const warning of item.adr.warnings) {
      warnings.push({ number: item.adr.number, path: item.source.path, ...warning });
    }
  }
  const set = validateAdrSet(
    adrs.map((item) => ({
      number: item.adr.number,
      path: item.source.path,
      status: item.adr.status,
      supersedes: item.adr.supersedes,
    })),
  );
  for (const warning of set.warnings) {
    warnings.push({ ...warning, path: pathOf.get(warning.number) ?? "" });
  }
  warnings.sort((a, b) => a.number - b.number);
  return { adrs, duplicates, problems, warnings };
}

export function boundedWarnings(warnings: readonly AdrNotice[]): {
  items: AdrNotice[];
  complete: boolean;
} {
  return {
    items: warnings.slice(0, MAX_ADR_SYNC_WARNINGS),
    complete: warnings.length <= MAX_ADR_SYNC_WARNINGS,
  };
}

export type PathDisplay = (absolute: string) => string;

export async function pathDisplay(cwd: string): Promise<PathDisplay> {
  const from = await realpath(cwd).catch(() => cwd);
  return (absolute) => posix(relative(from, absolute)) || ".";
}

export function duplicateNumbersError(duplicates: AdrSetCheck["duplicates"]): CliError {
  const list = duplicates
    .map(
      ([number, sources]) =>
        `${formatAdrNumber(number)} (${sources.map((source) => source.path).join(", ")})`,
    )
    .join("; ");
  return new CliError("CONFLICT", `More than one file has the same ADR number: ${list}.`, {
    hint: "Give each ADR its own number: rename the newer file to a free number (hivemind adr new reserves one).",
  });
}

export function adrInvalidError(
  context: Pick<CommandContext, "json" | "report">,
  lead: string,
  problems: readonly AdrFileProblem[],
  display: PathDisplay,
  hint?: string,
): CliError {
  if (!context.json) {
    for (const problem of problems) {
      context.report.info(
        `${display(problem.source.absolute)}: ${problem.code}: ${problem.message}`,
      );
    }
    const files = new Set(problems.map((problem) => problem.source.path)).size;
    return new CliError(
      CLI_ERROR_CODES.adrInvalid,
      `${lead}: ${problems.length} ${problems.length === 1 ? "problem" : "problems"} in ${files} ADR ${files === 1 ? "file" : "files"} (listed above).`,
      { hint },
    );
  }
  const list = problems
    .map((problem) => `${problem.source.path}: ${problem.code}: ${problem.message}`)
    .join("; ");
  return new CliError(CLI_ERROR_CODES.adrInvalid, `${lead}: ${list}`, { hint });
}

export interface FileReplacement {
  path: string;
  contents: string;
}

export async function replaceFiles(
  replacements: readonly FileReplacement[],
): Promise<{ replaced: number }> {
  const temps: string[] = [];
  try {
    for (const replacement of replacements) {
      const mode = (await stat(replacement.path)).mode & 0o777;
      const temp = await writeTemp(replacement.path, replacement.contents, mode);
      temps.push(temp);
      await chmod(temp, mode);
    }
  } catch (error) {
    await Promise.all(temps.map((temp) => rm(temp, { force: true })));
    throw ioError(
      `Cannot write ${dirname(replacements[0]?.path ?? ".")}: ${(error as Error).message}`,
      error,
    );
  }
  let replaced = 0;
  try {
    for (const [index, replacement] of replacements.entries()) {
      await rename(temps[index] as string, replacement.path);
      replaced += 1;
    }
  } catch (error) {
    await Promise.all(temps.slice(replaced).map((temp) => rm(temp, { force: true })));
    throw ioError(
      `Cannot replace ${replacements[replaced]?.path}: ${(error as Error).message}. ${replaced} of ${replacements.length} files were replaced.`,
      error,
    );
  }
  for (const directory of new Set(replacements.map((replacement) => dirname(replacement.path)))) {
    await syncDir(directory);
  }
  return { replaced };
}

function isInside(parent: string, path: string): boolean {
  const below = relative(parent, path);
  return below === "" || (!below.startsWith("..") && !isAbsolute(below));
}

export async function assertAdrDirectoryInside(location: AdrLocation): Promise<void> {
  let base: string;
  try {
    base = await realpath(location.base);
  } catch (error) {
    throw ioError(`Cannot resolve ${location.base}: ${(error as Error).message}`, error);
  }
  let path = location.base;
  for (const part of relative(location.base, location.dir).split(sep)) {
    path = join(path, part);
    try {
      await lstat(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw ioError(`Cannot read ${path}: ${(error as Error).message}`, error);
    }
    const target = await realpath(path).catch(() => null);
    if (target === null || !isInside(base, target)) {
      const refusal = new UnsafeFileError(
        path,
        target === null
          ? `${path} is a symbolic link that leads nowhere, which hivemind does not follow when writing ADR files`
          : `${path} is a symbolic link to ${target}, outside ${location.base}, which hivemind does not follow when writing ADR files`,
        `Replace it with a real directory inside ${location.base}.`,
      );
      throw ioError(refusal.message, refusal, refusal.hint);
    }
  }
}

export async function ensureAdrDirectory(location: AdrLocation): Promise<void> {
  await assertAdrDirectoryInside(location);
  try {
    await mkdir(location.dir, { recursive: true });
  } catch (error) {
    throw ioError(`Cannot create ${location.dir}: ${(error as Error).message}`, error);
  }
  await assertAdrDirectoryInside(location);
}
