import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { type CommentCounts, compareCounts, parseBaseline, serializeBaseline } from "./ratchet.ts";
import { findComments, isScanned } from "./scan.ts";
import { sameYamlData, stripComments } from "./strip.ts";

const BASELINE_PATH = "packages/comment-lint/baseline.json";

const USAGE = `Usage: pnpm lint:comments <command>

Code comments are banned (docs/adr/0020-no-code-comments.md). The baseline at
${BASELINE_PATH} caps the comments each file may still have, and it only ratchets down.

  check                        Fail if a file has more comments than its baseline allows,
                               or fewer (then run update to lock the progress in).
  update [--allow-increase]    Rewrite the baseline from the current counts. Refuses to raise
                               a count unless --allow-increase is given.
  list [path...]               Print every non-directive comment as JSON (default: all files).
                               A directory stands for the scanned files under it.
  strip <path...>              Delete every non-directive comment from the named files or
                               directories. Writes nothing if any file is refused.
  same-yaml <path...>          Fail if a named YAML file's data differs from its committed
                               version, as after deleting its comments by hand.
  same-yaml --before <copy> <path>
                               Compare against a copy saved before editing instead, for a
                               file with no committed version.

Directives (biome-ignore, @ts-expect-error, triple-slash references, ...) are exempt.`;

function repoRoot(): string {
  return execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
}

function scannedFiles(root: string): string[] {
  const output = execFileSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    { cwd: root, encoding: "utf8" },
  );
  return [...new Set(output.split("\0"))]
    .filter((path) => path !== "" && isScanned(path) && existsSync(join(root, path)))
    .sort();
}

function countComments(root: string, paths: string[]): CommentCounts {
  const counts: CommentCounts = {};
  for (const path of paths) {
    const comments = findComments(path, readFileSync(join(root, path), "utf8"));
    const count = comments.filter((comment) => !comment.directive).length;
    if (count > 0) counts[path] = count;
  }
  return counts;
}

function readBaseline(root: string): CommentCounts {
  const path = join(root, BASELINE_PATH);
  return existsSync(path) ? parseBaseline(readFileSync(path, "utf8")) : {};
}

function filesInScope(root: string, paths: string[]): string[] {
  const scanned = scannedFiles(root);
  const files = paths.flatMap((argument) => {
    const path = relative(root, resolve(argument));
    if (!statSync(join(root, path)).isDirectory()) return [path];
    return scanned.filter((file) => path === "" || file.startsWith(`${path}/`));
  });
  return [...new Set(files)];
}

function check(root: string): number {
  const actual = countComments(root, scannedFiles(root));
  const { grown, shrunk } = compareCounts(readBaseline(root), actual);
  for (const change of grown) {
    process.stderr.write(
      `${change.path}: ${change.actual} comments, the baseline allows ${change.allowed}\n`,
    );
    const comments = findComments(change.path, readFileSync(join(root, change.path), "utf8"));
    for (const comment of comments.filter((candidate) => !candidate.directive)) {
      const preview = comment.text.trim().split("\n")[0]?.slice(0, 80) ?? "";
      process.stderr.write(`  ${change.path}:${comment.line}  ${preview}\n`);
    }
  }
  if (grown.length > 0) {
    process.stderr.write(
      "\nCode comments are banned (docs/adr/0020-no-code-comments.md). Say what code does with\n" +
        "names and types, put why it is that way in an ADR, and file an issue for a workaround.\n",
    );
  }
  if (shrunk.length > 0) {
    process.stderr.write(
      `\n${shrunk.length} file(s) have fewer comments than ${BASELINE_PATH} allows. ` +
        "Run `pnpm lint:comments update` and commit the baseline to lock that in.\n",
    );
  }
  return grown.length > 0 || shrunk.length > 0 ? 1 : 0;
}

function update(root: string, allowIncrease: boolean): number {
  const actual = countComments(root, scannedFiles(root));
  const { grown } = compareCounts(readBaseline(root), actual);
  if (grown.length > 0 && !allowIncrease) {
    for (const change of grown) {
      process.stderr.write(`${change.path}: ${change.allowed} -> ${change.actual}\n`);
    }
    process.stderr.write("Refusing to raise the baseline. Delete the new comments instead.\n");
    return 1;
  }
  writeFileSync(join(root, BASELINE_PATH), serializeBaseline(actual));
  const total = Object.values(actual).reduce((sum, count) => sum + count, 0);
  process.stdout.write(
    `${BASELINE_PATH}: ${total} comments in ${Object.keys(actual).length} files\n`,
  );
  return 0;
}

function list(root: string, paths: string[]): number {
  const files = paths.length > 0 ? filesInScope(root, paths) : scannedFiles(root);
  const comments = files.flatMap((path) =>
    findComments(path, readFileSync(join(root, path), "utf8"))
      .filter((comment) => !comment.directive)
      .map(({ kind, line, endLine, text }) => ({ path, line, endLine, kind, text })),
  );
  process.stdout.write(`${JSON.stringify(comments, null, 2)}\n`);
  return 0;
}

function strip(root: string, paths: string[]): number {
  if (paths.length === 0) {
    process.stderr.write("strip needs at least one path\n");
    return 2;
  }
  const changes: { absolute: string; stripped: string }[] = [];
  for (const path of filesInScope(root, paths)) {
    if (!isScanned(path)) continue;
    const absolute = join(root, path);
    const source = readFileSync(absolute, "utf8");
    try {
      const stripped = stripComments(path, source);
      if (stripped !== source) changes.push({ absolute, stripped });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      process.stderr.write(`${path}: ${message}\nNo files were changed.\n`);
      return 1;
    }
  }
  for (const { absolute, stripped } of changes) writeFileSync(absolute, stripped);
  return 0;
}

function sameYaml(root: string, argv: string[]): number {
  const beforeFlag = argv.indexOf("--before");
  const before = beforeFlag === -1 ? null : argv[beforeFlag + 1];
  const paths =
    beforeFlag === -1 ? argv : argv.filter((_, i) => i !== beforeFlag && i !== beforeFlag + 1);
  if (before === undefined || paths.length === 0 || (before !== null && paths.length !== 1)) {
    process.stderr.write("usage: same-yaml <path...> | same-yaml --before <copy> <path>\n");
    return 2;
  }
  const files = filesInScope(root, paths).filter((path) => /\.ya?ml$/.test(path));
  if (files.length === 0) {
    process.stderr.write("same-yaml found no YAML file in the given paths\n");
    return 2;
  }
  let failed = 0;
  for (const path of files) {
    const original =
      before === null ? committedSource(root, path) : readFileSync(resolve(before), "utf8");
    if (original === null) {
      process.stderr.write(
        `${path}: has no committed version; save a copy before editing and run same-yaml --before <copy> ${path}\n`,
      );
      failed++;
    } else if (!sameYamlData(original, readFileSync(join(root, path), "utf8"))) {
      process.stderr.write(
        `${path}: its YAML data differs from ${before ?? "the committed version"}\n`,
      );
      failed++;
    }
  }
  return failed === 0 ? 0 : 1;
}

function committedSource(root: string, path: string): string | null {
  try {
    return execFileSync("git", ["show", `HEAD:${path}`], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return null;
  }
}

function main(argv: string[]): number {
  const [command = "check", ...rest] = argv;
  const root = repoRoot();
  switch (command) {
    case "check":
      return check(root);
    case "update":
      return update(root, rest.includes("--allow-increase"));
    case "list":
      return list(root, rest);
    case "strip":
      return strip(root, rest);
    case "same-yaml":
      return sameYaml(root, rest);
    case "help":
    case "--help":
      process.stdout.write(`${USAGE}\n`);
      return 0;
    default:
      process.stderr.write(`${USAGE}\n`);
      return 2;
  }
}

process.exitCode = main(process.argv.slice(2));
