import { type ParserPlugin, parse } from "@babel/parser";
import type { File } from "@babel/types";

export type CommentKind = "line" | "block" | "hash";

export interface SourceComment {
  kind: CommentKind;
  start: number;
  end: number;
  line: number;
  endLine: number;
  text: string;
  directive: boolean;
}

const SCRIPT_EXTENSIONS = new Set(["ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs"]);
const TYPESCRIPT_EXTENSIONS = new Set(["ts", "mts", "cts"]);
const HASH_EXTENSIONS = new Set(["yml", "yaml", "sh"]);

const DIRECTIVE =
  /^[\s*]*(?:biome-ignore|@ts-(?:expect-error|ignore|nocheck|check)\b|\/\s*<reference\b|@vitest-environment\b|@jsxImportSource\b|webpack[A-Z]|[#@]__PURE__|shellcheck\b|yaml-language-server:)/;

const VERSION_TAG = /^\s*v\d+(?:\.\d+)*\s*$/;

export function extensionOf(path: string): string {
  return /\.([^./]+)$/.exec(path)?.[1] ?? "";
}

export function isScanned(path: string): boolean {
  const extension = extensionOf(path);
  return SCRIPT_EXTENSIONS.has(extension) || extension === "css" || HASH_EXTENSIONS.has(extension);
}

export function isDirective(text: string): boolean {
  return DIRECTIVE.test(text);
}

interface RawComment {
  kind: CommentKind;
  start: number;
  end: number;
  text: string;
}

export function findComments(path: string, source: string): SourceComment[] {
  const extension = extensionOf(path);
  let raw: RawComment[];
  if (SCRIPT_EXTENSIONS.has(extension)) raw = scriptComments(path, source);
  else if (extension === "css") raw = cssComments(source);
  else if (extension === "sh") raw = shellComments(source);
  else if (HASH_EXTENSIONS.has(extension)) raw = yamlComments(source);
  else return [];
  const lineStarts = lineStartsOf(source);
  return raw.map((comment) => ({
    ...comment,
    line: lineAt(lineStarts, comment.start),
    endLine: lineAt(lineStarts, Math.max(comment.start, comment.end - 1)),
    directive:
      isDirective(comment.text) || (comment.kind === "hash" && VERSION_TAG.test(comment.text)),
  }));
}

export interface Range {
  start: number;
  end: number;
}

export function parseScript(path: string, source: string): File | null {
  const extension = extensionOf(path);
  if (!SCRIPT_EXTENSIONS.has(extension)) return null;
  const plugins: ParserPlugin[] = TYPESCRIPT_EXTENSIONS.has(extension)
    ? ["typescript"]
    : extension === "tsx"
      ? ["typescript", "jsx"]
      : ["jsx"];
  return parse(source, { sourceType: "module", plugins, attachComment: false });
}

export function emptyJsxContainers(path: string, source: string): Range[] {
  const file = parseScript(path, source);
  const containers: Range[] = [];
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (typeof value !== "object" || value === null) return;
    const node = value as { type?: unknown; start?: unknown; end?: unknown; expression?: unknown };
    if (
      node.type === "JSXExpressionContainer" &&
      typeof node.start === "number" &&
      typeof node.end === "number" &&
      (node.expression as { type?: unknown } | undefined)?.type === "JSXEmptyExpression"
    ) {
      containers.push({ start: node.start, end: node.end });
    }
    for (const [key, child] of Object.entries(node)) {
      if (key !== "loc" && key !== "comments") visit(child);
    }
  };
  if (file !== null) visit(file.program);
  return containers;
}

function scriptComments(path: string, source: string): RawComment[] {
  const file = parseScript(path, source);
  const comments: RawComment[] = [];
  for (const comment of file?.comments ?? []) {
    if (comment.start === undefined || comment.end === undefined) continue;
    comments.push({
      kind: comment.type === "CommentLine" ? "line" : "block",
      start: comment.start,
      end: comment.end,
      text: comment.value,
    });
  }
  return comments;
}

function cssComments(source: string): RawComment[] {
  const comments: RawComment[] = [];
  let quote: string | null = null;
  for (let index = 0; index < source.length; index++) {
    const char = source[index];
    if (quote !== null) {
      if (char === "\\") index++;
      else if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === "/" && source[index + 1] === "*") {
      const close = source.indexOf("*/", index + 2);
      const end = close === -1 ? source.length : close + 2;
      comments.push({
        kind: "block",
        start: index,
        end,
        text: source.slice(index + 2, close === -1 ? end : close),
      });
      index = end - 1;
    }
  }
  return comments;
}

function shellComments(source: string): RawComment[] {
  const comments: RawComment[] = [];
  let quote: string | null = null;
  let heredoc: { delimiter: string; indented: boolean } | null = null;
  let offset = 0;
  const lines = source.split("\n");
  for (const [lineIndex, line] of lines.entries()) {
    const lineOffset = offset;
    offset += line.length + 1;
    if (heredoc !== null) {
      const candidate = heredoc.indented ? line.replace(/^\t+/, "") : line;
      if (candidate === heredoc.delimiter) heredoc = null;
      continue;
    }
    if (lineIndex === 0 && line.startsWith("#!")) continue;
    for (let index = 0; index < line.length; index++) {
      const char = line[index];
      if (quote !== null) {
        if (char === "\\" && quote === '"') index++;
        else if (char === quote) quote = null;
        continue;
      }
      if (char === "\\") {
        index++;
        continue;
      }
      if (char === '"' || char === "'") {
        quote = char;
        continue;
      }
      if (char === "#" && (index === 0 || /\s/.test(line[index - 1] ?? ""))) {
        comments.push({
          kind: "hash",
          start: lineOffset + index,
          end: lineOffset + line.length,
          text: line.slice(index + 1),
        });
        break;
      }
    }
    if (quote === null) {
      const match = /<<(-?)\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\2/.exec(line);
      if (match?.[3] !== undefined) heredoc = { delimiter: match[3], indented: match[1] === "-" };
    }
  }
  return comments;
}

const YAML_BLOCK_SCALAR = /(?:^|:\s+|-\s+)[|>][-+1-9]{0,2}\s*$/;

function yamlComments(source: string): RawComment[] {
  const comments: RawComment[] = [];
  let quote: string | null = null;
  let blockParentColumn: number | null = null;
  let offset = 0;
  for (const line of source.split("\n")) {
    const lineOffset = offset;
    offset += line.length + 1;
    const indent = line.length - line.trimStart().length;
    if (blockParentColumn !== null) {
      if (line.trim() === "" || indent > blockParentColumn) continue;
      blockParentColumn = null;
    }
    let valueStart = quote === null;
    let commentAt = -1;
    for (let index = 0; index < line.length; index++) {
      const char = line[index] ?? "";
      if (quote === "'") {
        if (char === "'" && line[index + 1] === "'") index++;
        else if (char === "'") quote = null;
        continue;
      }
      if (quote === '"') {
        if (char === "\\") index++;
        else if (char === '"') quote = null;
        continue;
      }
      if (/\s/.test(char)) continue;
      if (char === "#" && (index === 0 || /\s/.test(line[index - 1] ?? ""))) {
        commentAt = index;
        break;
      }
      if (valueStart && (char === '"' || char === "'")) {
        quote = char;
        valueStart = false;
        continue;
      }
      const next = line[index + 1] ?? "";
      valueStart =
        ((char === "-" || char === ":" || char === "?") && (next === "" || /\s/.test(next))) ||
        char === "[" ||
        char === "{" ||
        char === ",";
    }
    if (commentAt >= 0) {
      comments.push({
        kind: "hash",
        start: lineOffset + commentAt,
        end: lineOffset + line.length,
        text: line.slice(commentAt + 1),
      });
    }
    const code = commentAt >= 0 ? line.slice(0, commentAt) : line;
    if (quote === null && YAML_BLOCK_SCALAR.test(code)) {
      blockParentColumn = blockScalarParentColumn(line, indent);
    }
  }
  return comments;
}

function blockScalarParentColumn(line: string, indent: number): number {
  let column = indent;
  while (line.startsWith("- ", column)) {
    column += 2;
    while (line[column] === " ") column++;
  }
  const rest = line.slice(column);
  return rest.startsWith("|") || rest.startsWith(">") ? indent : column;
}

function lineStartsOf(source: string): number[] {
  const starts = [0];
  for (let index = 0; index < source.length; index++) {
    if (source[index] === "\n") starts.push(index + 1);
  }
  return starts;
}

function lineAt(lineStarts: number[], offset: number): number {
  let low = 0;
  let high = lineStarts.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if ((lineStarts[middle] ?? 0) <= offset) low = middle;
    else high = middle - 1;
  }
  return low + 1;
}
