import { isDeepStrictEqual } from "node:util";
import {
  emptyJsxContainers,
  extensionOf,
  findComments,
  parseScript,
  type Range,
  yamlData,
} from "./scan.ts";

export function stripComments(path: string, source: string): string {
  const removable = findComments(path, source).filter((comment) => !comment.directive);
  if (removable.length === 0) return source;
  const containers = emptyJsxContainers(path, source);
  const ranges: Removal[] = removable.map((comment) => {
    const container = containers.find(
      (candidate) => candidate.start <= comment.start && comment.end <= candidate.end,
    );
    return container === undefined
      ? { start: comment.start, end: comment.end, jsx: false }
      : { ...container, jsx: true };
  });
  const unique = ranges.filter(
    (range, index) => ranges.findIndex((other) => other.start === range.start) === index,
  );
  const extension = extensionOf(path);
  const css = extension === "css";
  const shell = extension === "sh";
  let result = source;
  for (const range of unique.toReversed()) {
    result = range.jsx ? removeJsxContainer(result, range) : removeRange(result, range, css, shell);
  }
  parseScript(path, result);
  if (extension === "yml" || extension === "yaml") assertSameYamlData(source, result);
  return result;
}

function assertSameYamlData(original: string, stripped: string): void {
  if (!isDeepStrictEqual(yamlData(original), yamlData(stripped))) {
    throw new Error(
      "removing these comments would change the YAML's data (a comment may end a block scalar); remove them by hand",
    );
  }
}

function isJsxText(before: string | undefined, after: string | undefined): boolean {
  return (
    before !== undefined && after !== undefined && !/[\s>}]/.test(before) && !/[<{]/.test(after)
  );
}

interface Removal extends Range {
  jsx: boolean;
}

function removeJsxContainer(source: string, { start, end }: Range): string {
  const lineStart = source.lastIndexOf("\n", start - 1) + 1;
  const lineEnd = lineEndAt(source, end);
  const startsLine = source.slice(lineStart, start).trim() === "";
  const endsLine = source.slice(end, lineEnd).trim() === "";
  if (!startsLine || !endsLine) {
    const joinsTextAcrossLines =
      (endsLine &&
        lineEnd < source.length &&
        isJsxText(source[start - 1], source.slice(lineEnd).trimStart()[0])) ||
      (startsLine &&
        lineStart > 0 &&
        isJsxText(source.slice(0, lineStart).trimEnd().at(-1), source[end]));
    if (joinsTextAcrossLines) {
      const line = source.slice(0, start).split("\n").length;
      throw new Error(
        `line ${line}: removing this JSX comment would add a space between the text around it; remove it by hand`,
      );
    }
    return source.slice(0, start) + source.slice(end);
  }
  const previous = source.slice(0, lineStart).trimEnd().at(-1) ?? "";
  const next = source.slice(lineEnd).trimStart().at(0) ?? "";
  if (!/[>}(]/.test(previous) && !/[<{)]/.test(next)) {
    const line = source.slice(0, start).split("\n").length;
    throw new Error(
      `line ${line}: removing this JSX comment would join the text around it; remove it by hand`,
    );
  }
  return removeWholeLines(source, lineStart, lineEnd);
}

function removeRange(source: string, { start, end }: Range, css: boolean, shell: boolean): string {
  const lineStart = source.lastIndexOf("\n", start - 1) + 1;
  const lineEnd = lineEndAt(source, end);
  const before = source.slice(lineStart, start);
  const after = source.slice(end, lineEnd);
  if (before.trim() === "" && after.trim() === "") {
    if (shell && continuesOntoNextLine(source.slice(0, Math.max(lineStart - 1, 0)))) {
      return source.slice(0, lineStart) + source.slice(lineEnd);
    }
    return removeWholeLines(source, lineStart, lineEnd);
  }
  if (after.trim() === "") {
    const kept = source.slice(0, start).trimEnd();
    const escaped =
      (shell || css) && continuesOntoNextLine(kept) ? (source[kept.length] ?? "") : "";
    return kept + escaped + source.slice(end);
  }
  if (before.trim() === "") {
    return source.slice(0, start) + source.slice(end).trimStart();
  }
  if (css) {
    const rest = source.slice(end);
    if (/\s$/.test(before)) return source.slice(0, start) + rest.trimStart();
    if (
      /^\s/.test(rest) ||
      CSS_SAFE_BEFORE.test(before.at(-1) ?? "") ||
      CSS_SAFE_AFTER.test(rest[0] ?? "")
    ) {
      return source.slice(0, start) + rest;
    }
    const line = source.slice(0, start).split("\n").length;
    throw new Error(
      `line ${line}: removing this CSS comment could join the tokens around it; remove it by hand`,
    );
  }
  const joined = source.slice(0, start).trimEnd();
  const rest = source.slice(end).trimStart();
  if (source.slice(start, end).includes("\n")) return `${joined}\n${rest}`;
  const tight =
    /[([]$/.test(joined) || /^[)\],;]/.test(rest) || (joined.endsWith("{") && rest.startsWith("}"));
  return tight ? joined + rest : `${joined} ${rest}`;
}

const CSS_SAFE_BEFORE = /[{};,()[\]:]/;
const CSS_SAFE_AFTER = /[{};,)[\]:]/;

function continuesOntoNextLine(textBeforeNewline: string): boolean {
  const backslashes = /\\*$/.exec(textBeforeNewline)?.[0].length ?? 0;
  return backslashes % 2 === 1;
}

function lineEndAt(source: string, offset: number): number {
  const newline = source.indexOf("\n", offset);
  return newline === -1 ? source.length : newline;
}

function removeWholeLines(source: string, lineStart: number, lineEnd: number): string {
  let removeEnd = lineEnd < source.length ? lineEnd + 1 : lineEnd;
  const previousBlank = lineStart === 0 || isBlankLineEndingAt(source, lineStart - 1);
  if (previousBlank) {
    const nextEnd = lineEndAt(source, removeEnd);
    if (removeEnd < source.length && source.slice(removeEnd, nextEnd).trim() === "") {
      removeEnd = nextEnd < source.length ? nextEnd + 1 : nextEnd;
    }
  }
  return source.slice(0, lineStart) + source.slice(removeEnd);
}

function isBlankLineEndingAt(source: string, newlineIndex: number): boolean {
  const previousStart = source.lastIndexOf("\n", newlineIndex - 1) + 1;
  return source.slice(previousStart, newlineIndex).trim() === "";
}
