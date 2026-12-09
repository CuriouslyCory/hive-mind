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
  const comments = findComments(path, source);
  const removable = comments.filter((comment) => !comment.directive);
  if (removable.length === 0) return source;
  const directives = comments.filter((comment) => comment.directive);
  const containers = emptyJsxContainers(path, source).filter(
    (container) =>
      !directives.some(
        (directive) => container.start <= directive.start && directive.end <= container.end,
      ),
  );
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
  const language = languageOf(extensionOf(path));
  let result = source;
  for (const range of unique.toReversed()) {
    result = range.jsx
      ? removeJsxContainer(path, result, range)
      : removeRange(result, range, language);
  }
  parseScript(path, result);
  if (language === "yaml") assertSameYamlData(source, result);
  return result;
}

export function sameYamlData(before: string, after: string): boolean {
  return isDeepStrictEqual(yamlData(before), yamlData(after));
}

function assertSameYamlData(original: string, stripped: string): void {
  if (!sameYamlData(original, stripped)) {
    throw new Error(
      "removing these comments would change the YAML's data (a comment may end a block scalar); remove them by hand",
    );
  }
}

interface Removal extends Range {
  jsx: boolean;
}

type Language = "script" | "css" | "shell" | "yaml";

function languageOf(extension: string): Language {
  if (extension === "css") return "css";
  if (extension === "sh") return "shell";
  if (extension === "yml" || extension === "yaml") return "yaml";
  return "script";
}

const BLANK: Record<Language, RegExp> = {
  script: /\s/,
  css: /[ \t\n\r\f]/,
  shell: /[ \t]/,
  yaml: /[ \t]/,
};

function isBlank(text: string, blank: RegExp): boolean {
  return [...text].every((character) => blank.test(character));
}

function trimBlankEnd(text: string, blank: RegExp): string {
  let end = text.length;
  while (end > 0 && blank.test(text[end - 1] ?? "")) end--;
  return text.slice(0, end);
}

function trimBlankStart(text: string, blank: RegExp): string {
  let start = 0;
  while (start < text.length && blank.test(text[start] ?? "")) start++;
  return text.slice(start);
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
  let text = "";
  for (const child of children) {
    if (child.type === "JSXText" && typeof child.value === "string") {
      text += cleanJsxText(child.value);
      continue;
    }
    if (text !== "") rendered.push(text);
    text = "";
    const empty =
      child.type === "JSXExpressionContainer" &&
      (child.expression as { type?: unknown } | undefined)?.type === "JSXEmptyExpression";
    if (!empty) rendered.push(String(child.type));
  }
  if (text !== "") rendered.push(text);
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

function removeRange(source: string, { start, end }: Range, language: Language): string {
  const blank = BLANK[language];
  const css = language === "css";
  const shell = language === "shell";
  const lineStart = source.lastIndexOf("\n", start - 1) + 1;
  const lineEnd = lineEndAt(source, end);
  const before = source.slice(lineStart, start);
  const after = source.slice(end, lineEnd);
  if (isBlank(before, blank) && isBlank(after, blank)) {
    if (shell && continuesOntoNextLine(source.slice(0, Math.max(lineStart - 1, 0)))) {
      return source.slice(0, lineStart) + source.slice(lineEnd);
    }
    if (css && lineFollowsOpenCssHexEscape(source, lineStart)) {
      return source.slice(0, lineStart) + source.slice(lineEnd);
    }
    return removeWholeLines(source, lineStart, lineEnd, blank);
  }
  if (isBlank(after, blank)) {
    const prefix = source.slice(0, start);
    const kept = trimBlankEnd(prefix, blank);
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
  if (isBlank(before, blank)) {
    if (css && before === "" && lineFollowsOpenCssHexEscape(source, lineStart)) {
      return source.slice(0, start) + source.slice(end);
    }
    return source.slice(0, start) + trimBlankStart(source.slice(end), blank);
  }
  if (css) {
    const rest = source.slice(end);
    const spaceBefore = blank.test(before.at(-1) ?? "");
    const spaceAfter = blank.test(rest[0] ?? "");
    if (spaceBefore && !cssWhitespaceBelongsToEscape(before)) {
      return source.slice(0, start) + trimBlankStart(rest, blank);
    }
    if (spaceAfter && endsWithOpenCssHexEscape(before)) {
      return `${source.slice(0, start)} ${rest}`;
    }
    if (
      spaceAfter ||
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
  const joined = trimBlankEnd(source.slice(0, start), blank);
  const rest = trimBlankStart(source.slice(end), blank);
  if (LINE_TERMINATOR.test(source.slice(joined.length, source.length - rest.length))) {
    return `${joined}\n${rest}`;
  }
  const tight =
    /[([]$/.test(joined) || /^[)\],;]/.test(rest) || (joined.endsWith("{") && rest.startsWith("}"));
  return tight ? joined + rest : `${joined} ${rest}`;
}

const LINE_TERMINATOR = /[\n\r\u2028\u2029]/;
const CSS_SAFE_BEFORE = /[{};,()[\]:]/;
const CSS_SAFE_AFTER = /[{};,)[\]:]/;

function cssWhitespaceBelongsToEscape(textEndingInWhitespace: string): boolean {
  const body = textEndingInWhitespace.slice(0, -1);
  return continuesOntoNextLine(body) || endsWithOpenCssHexEscape(body);
}

function lineFollowsOpenCssHexEscape(source: string, lineStart: number): boolean {
  return endsWithOpenCssHexEscape(source.slice(0, lineStart).replace(/(?:\r\n|[\n\r\f])$/, ""));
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

function removeWholeLines(
  source: string,
  lineStart: number,
  lineEnd: number,
  blank: RegExp = BLANK.script,
): string {
  let removeEnd = lineEnd < source.length ? lineEnd + 1 : lineEnd;
  const previousBlank = lineStart === 0 || isBlankLineEndingAt(source, lineStart - 1, blank);
  if (previousBlank) {
    const nextEnd = lineEndAt(source, removeEnd);
    if (removeEnd < source.length && isBlank(source.slice(removeEnd, nextEnd), blank)) {
      removeEnd = nextEnd < source.length ? nextEnd + 1 : nextEnd;
    }
  }
  return source.slice(0, lineStart) + source.slice(removeEnd);
}

function isBlankLineEndingAt(source: string, newlineIndex: number, blank: RegExp): boolean {
  const previousStart = source.lastIndexOf("\n", newlineIndex - 1) + 1;
  return isBlank(source.slice(previousStart, newlineIndex), blank);
}
