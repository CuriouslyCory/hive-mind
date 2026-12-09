import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const CLI = resolve(import.meta.dirname, "../src/cli.ts");
let repo = "";

function git(...args: string[]): void {
  execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.com", ...args], {
    cwd: repo,
    stdio: "ignore",
  });
}

function sameYaml(...args: string[]): { status: number | null; stderr: string } {
  const result = spawnSync(process.execPath, [CLI, "same-yaml", ...args], {
    cwd: repo,
    encoding: "utf8",
  });
  return { status: result.status, stderr: result.stderr };
}

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "comment-lint-"));
  git("init", "-q");
  writeFileSync(join(repo, "a.yml"), "a: |+\n  hello\n# note\n\nb: 1 # inline\n");
  git("add", "a.yml");
  git("commit", "-q", "-m", "init");
});

afterEach(() => rmSync(repo, { recursive: true, force: true }));

describe("same-yaml", () => {
  it("passes when only a comment that does not change the data is deleted", () => {
    writeFileSync(join(repo, "a.yml"), "a: |+\n  hello\n# note\n\nb: 1\n");
    expect(sameYaml("a.yml").status).toBe(0);
  });

  it("fails when a deletion changes a block scalar", () => {
    writeFileSync(join(repo, "a.yml"), "a: |+\n  hello\n\nb: 1 # inline\n");
    const result = sameYaml("a.yml");
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/a\.yml: its YAML data differs/);
  });

  it("fails for a file with no committed version instead of skipping it", () => {
    writeFileSync(join(repo, "new.yml"), "a: 1\n");
    const result = sameYaml("new.yml");
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/new\.yml: has no committed version/);
  });

  it("compares an uncommitted file with a copy saved before editing", () => {
    writeFileSync(join(repo, "copy.yml"), "a: |+\n  hello\n# note\n\n");
    writeFileSync(join(repo, "new.yml"), "a: |+\n  hello\n# note\n\n");
    expect(sameYaml("--before", "copy.yml", "new.yml").status).toBe(0);
    writeFileSync(join(repo, "new.yml"), "a: |+\n  hello\n\n");
    expect(sameYaml("--before", "copy.yml", "new.yml").status).toBe(1);
  });

  it("fails when no YAML file is named", () => {
    writeFileSync(join(repo, "a.ts"), "export {};\n");
    expect(sameYaml("a.ts").status).toBe(2);
  });
});
