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
    result = range.jsx
      ? removeJsxContainer(path, result, range)
      : removeRange(result, range, css, shell);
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

interface Removal extends Range {
  jsx: boolean;
}

function removeJsxContainer(path: string, source: string, { start, end }: Range): string {
  const lineStart = source.lastIndexOf("\n", start - 1) + 1;
  const lineEnd = lineEndAt(source, end);
  const ownLine =
    source.slice(lineStart, start).trim() === "" && source.slice(end, lineEnd).trim() === "";
  const result = ownLine
    ? removeWholeLines(source, lineStart, lineEnd)
    : source.slice(0, start) + source.slice(end);
  if (jsxText(path, result) !== jsxText(path, source)) {
    const line = source.slice(0, start).split("\n").length;
    throw new Error(
      `line ${line}: removing this JSX comment would change the text around it; remove it by hand`,
    );
  }
  return result;
}

function jsxText(path: string, source: string): string {
  const elements: string[][] = [];
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (typeof value !== "object" || value === null) return;
    const node = value as { type?: unknown; children?: unknown };
    if (
      (node.type === "JSXElement" || node.type === "JSXFragment") &&
      Array.isArray(node.children)
    ) {
      elements.push(renderedChildren(node.children));
    }
    for (const [key, child] of Object.entries(node)) {
      if (key !== "loc" && key !== "comments") visit(child);
    }
  };
  visit(parseScript(path, source)?.program);
  return JSON.stringify(elements);
}

function renderedChildren(
  children: { type?: unknown; value?: unknown; expression?: unknown }[],
): string[] {
  const rendered: string[] = [];
  let text: string | null = null;
  for (const child of children) {
    if (child.type === "JSXText" && typeof child.value === "string") {
      text = (text ?? "") + cleanJsxText(child.value);
      continue;
    }
    const empty =
      child.type === "JSXExpressionContainer" &&
      (child.expression as { type?: unknown } | undefined)?.type === "JSXEmptyExpression";
    if (empty) continue;
    if (text !== null) rendered.push(text);
    text = null;
    rendered.push(String(child.type));
  }
  if (text !== null) rendered.push(text);
  return rendered;
}

function cleanJsxText(value: string): string {
  const lines = value.split(/\r\n|\n|\r/);
  const lastNonEmpty = lines.findLastIndex((line) => /[^ \t]/.test(line));
  let text = "";
  for (const [index, line] of lines.entries()) {
    let trimmed = line.replace(/\t/g, " ");
    if (index > 0) trimmed = trimmed.replace(/^ +/, "");
    if (index < lines.length - 1) trimmed = trimmed.replace(/ +$/, "");
    if (trimmed !== "") text += index === lastNonEmpty ? trimmed : `${trimmed} `;
  }
  return text;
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
    const prefix = source.slice(0, start);
    const kept = shell ? prefix.replace(/[ \t]+$/, "") : prefix.trimEnd();
    const owned = css
      ? kept.length < prefix.length &&
        cssWhitespaceBelongsToEscape(prefix.slice(0, kept.length + 1))
      : shell && continuesOntoNextLine(kept);
    const terminator = owned
      ? (prefix[kept.length] ?? "")
      : css && endsWithOpenCssHexEscape(kept)
        ? " "
        : "";
    return kept + terminator + source.slice(end);
  }
  if (before.trim() === "") {
    return source.slice(0, start) + source.slice(end).trimStart();
  }
  if (css) {
    const rest = source.slice(end);
    const unescapedSpaceBefore = /\s$/.test(before) && !cssWhitespaceBelongsToEscape(before);
    if (unescapedSpaceBefore) return source.slice(0, start) + rest.trimStart();
    if (/^\s/.test(rest) && endsWithOpenCssHexEscape(before)) {
      return `${source.slice(0, start)} ${rest}`;
    }
    if (
      /^\s/.test(rest) ||
      (CSS_SAFE_BEFORE.test(before.at(-1) ?? "") && !continuesOntoNextLine(before.slice(0, -1))) ||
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

function cssWhitespaceBelongsToEscape(textEndingInWhitespace: string): boolean {
  const body = textEndingInWhitespace.slice(0, -1);
  return continuesOntoNextLine(body) || endsWithOpenCssHexEscape(body);
}

function endsWithOpenCssHexEscape(text: string): boolean {
  const hexEscape = /(\\+)[0-9a-fA-F]{1,6}$/.exec(text);
  return hexEscape !== null && (hexEscape[1]?.length ?? 0) % 2 === 1;
}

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
