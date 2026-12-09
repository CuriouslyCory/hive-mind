import { type ParserPlugin, parse } from "@babel/parser";
import type { File } from "@babel/types";
import { Parser, parseAllDocuments } from "yaml";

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
const PINNED_ACTION = /^[ \t]*(?:-[ \t]+)?uses:[ \t]*[^\s#]+@[0-9a-f]{40}[ \t]+$/;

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
  return raw.map((comment) => {
    const line = lineAt(lineStarts, comment.start);
    const codeBefore = source.slice(lineStarts[line - 1] ?? 0, comment.start);
    const pinnedActionTag =
      (extension === "yml" || extension === "yaml") &&
      VERSION_TAG.test(comment.text) &&
      PINNED_ACTION.test(codeBefore);
    return {
      ...comment,
      line,
      endLine: lineAt(lineStarts, Math.max(comment.start, comment.end - 1)),
      directive: isDirective(comment.text) || pinnedActionTag,
    };
  });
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
  const sourceType = extension === "cjs" ? "commonjs" : "module";
  return parse(source, { sourceType, plugins, attachComment: false });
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

const CSS_IDENTIFIER_BEFORE =
  /(?:[\w-]|\P{ASCII}|\\[0-9a-fA-F]{1,6}[ \t\n\r\f]?|\\[^\n\r\f0-9a-fA-F])+$/u;
const CSS_WHITESPACE = /[ \t\n\r\f]/;

function isCssUrlFunction(source: string, openParenthesis: number): boolean {
  const name = CSS_IDENTIFIER_BEFORE.exec(
    source.slice(Math.max(0, openParenthesis - 64), openParenthesis),
  );
  if (name === null) return false;
  const decoded = name[0].replace(
    /\\([0-9a-fA-F]{1,6})[ \t\n\r\f]?|\\([\s\S])/g,
    (_, hex?: string, character?: string) =>
      hex === undefined
        ? (character ?? "")
        : String.fromCodePoint(Math.min(Number.parseInt(hex, 16), 0x10ffff)),
  );
  return decoded.toLowerCase() === "url";
}

const CSS_ESCAPE = /\\[0-9a-fA-F]{1,6}(?:\r\n|[ \t\n\r\f])?/y;

function unquotedUrlClose(source: string, from: number): number | null {
  let index = from;
  while (CSS_WHITESPACE.test(source[index] ?? "")) index++;
  if (source[index] === '"' || source[index] === "'") return null;
  while (index < source.length) {
    const char = source[index] ?? "";
    if (char === ")") return index;
    if (char === "\\") {
      CSS_ESCAPE.lastIndex = index;
      index += CSS_ESCAPE.exec(source)?.[0].length ?? 2;
      continue;
    }
    if (CSS_WHITESPACE.test(char)) {
      while (CSS_WHITESPACE.test(source[index] ?? "")) index++;
      return source[index] === ")" ? index : null;
    }
    if (char === '"' || char === "'" || char === "(") return null;
    index++;
  }
  return null;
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
    if (char === "\\") {
      index++;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === "(" && isCssUrlFunction(source, index)) {
      const close = unquotedUrlClose(source, index + 1);
      if (close !== null) {
        index = close;
        continue;
      }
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

type ShellContext =
  | "command"
  | "substitution"
  | "group"
  | "processSubstitution"
  | "extendedGlob"
  | "caseHeader"
  | "caseStatement"
  | "conditional"
  | "double"
  | "escapedDouble"
  | "single"
  | "ansi"
  | "backtick"
  | "parameter"
  | "arithmetic"
  | "arithmeticGroup";

interface Heredoc {
  delimiter: string;
  indented: boolean;
  quoted: boolean;
  parser: number;
}

const HEREDOC_OPERATOR =
  /<<(-?)[ \t]*((?:\$'(?:\\[\s\S]|[^'\\])*'|'[^']*'|"(?:\\[\s\S]|[^"\\])*"|\\[\s\S]|[^ \t\n;&|<>()'"\\])+)/y;
const CLOSED_BY_PARENTHESIS = new Set<ShellContext>([
  "substitution",
  "group",
  "processSubstitution",
]);
const SHELL_METACHARACTER = /[ \t\n;&|()<>]/;
const SHELL_RESERVED_PREFIX =
  /(?:^|(?<=[ \t\n;&|()]))(?:then|do|else|elif|if|while|until|time(?:[ \t]+-p)?|!|\{)[ \t]*$/;
const SHELL_FUNCTION_HEADER =
  /(?:^|(?<=[ \t\n;&|()]))function[ \t]+[^ \t\n;&|()<>]+[ \t]*(?:\(\)[ \t]*)?$/;

function shellComments(source: string): RawComment[] {
  const comments: RawComment[] = [];
  const stack: ShellContext[] = ["command"];
  const heredocs: Heredoc[] = [];
  const cases: { words: number; bodyStart: number }[] = [];
  let boundary = true;
  let index = source.startsWith("#!") ? lineEndAt(source, 0) : 0;
  const push = (context: ShellContext, width: number): void => {
    stack.push(context);
    index += width;
  };
  while (index < source.length) {
    const char = source[index] ?? "";
    const next = source[index + 1] ?? "";
    const context = stack[stack.length - 1] ?? "command";
    const commandLevel =
      context === "command" ||
      context === "substitution" ||
      context === "group" ||
      context === "processSubstitution" ||
      context === "backtick" ||
      context === "caseHeader" ||
      context === "caseStatement" ||
      context === "conditional";
    if (
      char === "\n" &&
      commandLevel &&
      heredocs.some(({ parser }) => parser === parserDepth(stack))
    ) {
      const ready = heredocs.filter(({ parser }) => parser === parserDepth(stack));
      heredocs.splice(
        0,
        heredocs.length,
        ...heredocs.filter(({ parser }) => parser !== parserDepth(stack)),
      );
      index = skipHeredocs(source, index + 1, ready);
      boundary = true;
      continue;
    }
    const currentCase = cases[cases.length - 1];
    if (
      context === "caseHeader" &&
      currentCase !== undefined &&
      boundary &&
      !/[ \t\n#]/.test(char) &&
      !(char === "\\" && next === "\n")
    ) {
      if (currentCase.words === 1 && startsShellWord(source, index, "in")) {
        stack.pop();
        push("caseStatement", 2);
        currentCase.bodyStart = index;
        continue;
      }
      currentCase.words++;
    }
    if (context === "single") {
      if (char === "'") stack.pop();
      index++;
      continue;
    }
    if (context === "ansi") {
      if (char === "\\") index += 2;
      else {
        if (char === "'") stack.pop();
        index++;
      }
      continue;
    }
    if (char === "`" && context === "backtick") {
      stack.pop();
      index++;
      boundary = false;
      continue;
    }
    if (char === "\\" && next === '"' && insideQuotedBacktick(stack)) {
      if (context === "escapedDouble") stack.pop();
      else stack.push("escapedDouble");
      index += 2;
      boundary = false;
      continue;
    }
    if (char === "\\") {
      if (commandLevel && next !== "\n") boundary = false;
      index += 2;
      continue;
    }
    if (char === "$" && next === "(" && source[index + 2] === "(") {
      push("arithmetic", 3);
      boundary = false;
      continue;
    }
    if (char === "$" && next === "(") {
      push("substitution", 2);
      boundary = true;
      continue;
    }
    if (char === "$" && next === "{") {
      push("parameter", 2);
      boundary = false;
      continue;
    }
    if (char === "`") {
      push("backtick", 1);
      boundary = true;
      continue;
    }
    if (context === "double" || context === "escapedDouble") {
      if (char === '"' && context === "double") stack.pop();
      index++;
      continue;
    }
    if (char === "$" && next === "'" && context !== "arithmetic") {
      push("ansi", 2);
      boundary = false;
      continue;
    }
    if (char === '"' || (char === "'" && context !== "arithmetic")) {
      push(char === '"' ? "double" : "single", 1);
      boundary = false;
      continue;
    }
    if (context === "extendedGlob") {
      if (char === "(") push("extendedGlob", 1);
      else {
        if (char === ")") stack.pop();
        index++;
      }
      continue;
    }
    if (context === "parameter") {
      if (char === "}") stack.pop();
      index++;
      continue;
    }
    if (context === "arithmetic" || context === "arithmeticGroup") {
      if (char === "(") push("arithmeticGroup", 1);
      else if (context === "arithmeticGroup" && char === ")") {
        stack.pop();
        index++;
      } else if (char === ")" && next === ")") {
        stack.pop();
        index += 2;
      } else index++;
      continue;
    }
    if (char === "#" && boundary) {
      const end = commentEndAt(source, index, stack.includes("backtick"));
      comments.push({ kind: "hash", start: index, end, text: source.slice(index + 1, end) });
      index = end;
      continue;
    }
    if (boundary && startsShellWord(source, index, "[[")) {
      if (atCommandStart(source.slice(0, index))) {
        push("conditional", 2);
        continue;
      }
    }
    if (boundary && context === "conditional" && startsShellWord(source, index, "]]")) {
      stack.pop();
      index += 2;
      boundary = false;
      continue;
    }
    if (context === "conditional" && char === "(") {
      push("extendedGlob", 1);
      boundary = false;
      continue;
    }
    if (boundary && startsShellWord(source, index, "case")) {
      if (atCommandStart(source.slice(0, index))) {
        push("caseHeader", 4);
        cases.push({ words: 0, bodyStart: -1 });
        boundary = false;
        continue;
      }
    }
    if (
      boundary &&
      context === "caseStatement" &&
      startsShellWord(source, index, "esac") &&
      atEsacPosition(source, index, currentCase?.bodyStart ?? -1)
    ) {
      stack.pop();
      cases.pop();
      index += 4;
      boundary = false;
      continue;
    }
    if (boundary && char === "(" && next === "(") {
      push("arithmetic", 2);
      continue;
    }
    if (char === "<" && next === "<") {
      if (source[index + 2] === "<") {
        index += 3;
        boundary = false;
        continue;
      }
      HEREDOC_OPERATOR.lastIndex = index;
      const match = HEREDOC_OPERATOR.exec(source);
      if (match !== null) {
        heredocs.push({ ...heredocOf(match), parser: parserDepth(stack) });
        index += match[0].length;
        boundary = false;
        continue;
      }
    }
    if ((char === "<" || char === ">") && next === "(") {
      push("processSubstitution", 2);
      boundary = true;
      continue;
    }
    if (char === "(" && /[@!?*+]/.test(source[index - 1] ?? "") && !boundary) {
      push("extendedGlob", 1);
      continue;
    }
    if (char === "(") {
      push("group", 1);
      boundary = true;
      continue;
    }
    if (char === ")" && CLOSED_BY_PARENTHESIS.has(context)) {
      stack.pop();
      index++;
      boundary = context === "group";
      continue;
    }
    if (context === "conditional" && (char === "|" || char === "&")) {
      boundary = next === char || source[index - 1] === char;
      index++;
      continue;
    }
    boundary = SHELL_METACHARACTER.test(char);
    index++;
  }
  return comments;
}

function commentEndAt(source: string, start: number, insideBacktick: boolean): number {
  const lineEnd = lineEndAt(source, start);
  if (!insideBacktick) return lineEnd;
  for (let index = start; index < lineEnd; index++) {
    if (source[index] === "\\") index++;
    else if (source[index] === "`") return index;
  }
  return lineEnd;
}

function startsShellWord(source: string, index: number, word: string): boolean {
  const after = source[index + word.length];
  return source.startsWith(word, index) && (after === undefined || SHELL_METACHARACTER.test(after));
}

function withoutTrailingContinuations(prefix: string): string {
  let text = prefix.replace(/[ \t]+$/, "");
  while (text.endsWith("\n") && (/\\*$/.exec(text.slice(0, -1))?.[0].length ?? 0) % 2 === 1) {
    text = text.slice(0, -2).replace(/[ \t]+$/, "");
  }
  return text;
}

function endsWithUnescapedOperator(prefix: string): boolean {
  const trimmed = withoutTrailingContinuations(prefix);
  if (trimmed === "") return true;
  if (!/[;&|()\n]$/.test(trimmed)) return false;
  const backslashes = /\\*$/.exec(trimmed.slice(0, -1))?.[0].length ?? 0;
  return backslashes % 2 === 0;
}

function atEsacPosition(source: string, index: number, bodyStart: number): boolean {
  const firstInBody =
    bodyStart !== -1 && /^(?:[ \t\n]|\\\n)*$/.test(source.slice(bodyStart, index));
  return firstInBody || endsWithUnescapedOperator(source.slice(0, index));
}

function atCommandStart(text: string): boolean {
  const prefix = withoutTrailingContinuations(text);
  if (/^[ \t\n]*$/.test(prefix) || endsWithUnescapedOperator(prefix)) return true;
  const reserved = SHELL_RESERVED_PREFIX.exec(prefix);
  if (reserved === null) return false;
  const beforeReserved = prefix.slice(0, reserved.index);
  if (atCommandStart(beforeReserved)) return true;
  const header = reserved[0].trimStart().startsWith("{")
    ? SHELL_FUNCTION_HEADER.exec(beforeReserved)
    : null;
  return header !== null && atCommandStart(beforeReserved.slice(0, header.index));
}

const ANSI_C_ESCAPES: Record<string, string> = {
  a: "\x07",
  b: "\b",
  e: "\x1b",
  E: "\x1b",
  f: "\f",
  n: "\n",
  r: "\r",
  t: "\t",
  v: "\v",
};

const ANSI_C_LITERAL = /^[\\'"?]$/;

function decodeAnsiC(body: string): string {
  return body.replace(
    /\\(?:x([0-9a-fA-F]{1,2})|u([0-9a-fA-F]{1,4})|U([0-9a-fA-F]{1,8})|([0-7]{1,3})|c([\s\S])|([\s\S]))/g,
    (
      _,
      hex?: string,
      unicode?: string,
      longUnicode?: string,
      octal?: string,
      control?: string,
      character?: string,
    ) => {
      if (hex !== undefined) return String.fromCharCode(Number.parseInt(hex, 16));
      const codePoint = unicode ?? longUnicode;
      if (codePoint !== undefined) {
        return String.fromCodePoint(Math.min(Number.parseInt(codePoint, 16), 0x10ffff));
      }
      if (octal !== undefined) return String.fromCharCode(Number.parseInt(octal, 8));
      if (control !== undefined)
        return String.fromCharCode(control.toUpperCase().charCodeAt(0) & 0x1f);
      const escaped = character ?? "";
      return ANSI_C_ESCAPES[escaped] ?? (ANSI_C_LITERAL.test(escaped) ? escaped : `\\${escaped}`);
    },
  );
}

const NESTED_PARSERS = new Set<ShellContext>(["substitution", "backtick", "processSubstitution"]);

function parserDepth(stack: ShellContext[]): number {
  return stack.filter((context) => NESTED_PARSERS.has(context)).length;
}

function insideQuotedBacktick(stack: ShellContext[]): boolean {
  const double = stack.lastIndexOf("double");
  return double >= 0 && stack.lastIndexOf("backtick") > double;
}

function heredocOf(match: RegExpExecArray): Omit<Heredoc, "parser"> {
  const word = match[2] ?? "";
  const delimiter = word.replace(
    /\$'((?:\\[\s\S]|[^'\\])*)'|'([^']*)'|"((?:\\[\s\S]|[^"\\])*)"|\\([\s\S])/g,
    (_, ansi?: string, single?: string, double?: string, escaped?: string) =>
      (ansi === undefined ? undefined : decodeAnsiC(ansi)) ??
      single ??
      double?.replace(/\\([\\$"`\n])/g, (__, character: string) =>
        character === "\n" ? "" : character,
      ) ??
      (escaped === "\n" ? "" : escaped) ??
      "",
  );
  return { delimiter, indented: match[1] === "-", quoted: /['"]|\\[^\n]/.test(word) };
}

function skipHeredocs(source: string, start: number, heredocs: Heredoc[]): number {
  let position = start;
  for (const heredoc of heredocs) {
    let logicalLine = "";
    while (position < source.length) {
      const end = lineEndAt(source, position);
      const line = source.slice(position, end);
      position = end + 1;
      logicalLine += heredoc.indented ? line.replace(/^\t+/, "") : line;
      if (!heredoc.quoted && (/\\*$/.exec(logicalLine)?.[0].length ?? 0) % 2 === 1) {
        logicalLine = logicalLine.slice(0, -1);
        continue;
      }
      if (logicalLine === heredoc.delimiter) break;
      logicalLine = "";
    }
  }
  return position;
}

function lineEndAt(source: string, from: number): number {
  const end = source.indexOf("\n", from);
  return end === -1 ? source.length : end;
}

export function yamlData(source: string): unknown[] {
  const documents = parseAllDocuments(source);
  if (!Array.isArray(documents)) return [];
  const [error] = documents.flatMap((document) => document.errors);
  if (error !== undefined) throw new Error(error.message);
  return documents.map((document) => document.toJS({ mapAsMap: true }));
}

function yamlComments(source: string): RawComment[] {
  yamlData(source);
  const comments: RawComment[] = [];
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (typeof value !== "object" || value === null) return;
    const token = value as { type?: unknown; offset?: unknown; source?: unknown };
    if (
      token.type === "comment" &&
      typeof token.offset === "number" &&
      typeof token.source === "string"
    ) {
      comments.push({
        kind: "hash",
        start: token.offset,
        end: token.offset + token.source.length,
        text: token.source.slice(1),
      });
      return;
    }
    for (const child of Object.values(token)) visit(child);
  };
  for (const document of new Parser().parse(source)) visit(document);
  return comments.sort((left, right) => left.start - right.start);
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
