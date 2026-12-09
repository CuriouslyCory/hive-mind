export const ADR_DIRECTORY = "docs/adr";

export const MAX_ADR_FILE_BYTES = 64 * 1024;

export const MAX_ADR_TITLE_LENGTH = 200;

export const MIN_ADR_NUMBER = 1;
export const MAX_ADR_NUMBER = 9999;

export const MAX_ADR_SLUG_LENGTH = 100;

export const ADR_STATUSES = ["proposed", "accepted", "superseded", "deprecated"] as const;

export type AdrStatus = (typeof ADR_STATUSES)[number];

export const ADR_SECTIONS: readonly string[] = [
  "Context",
  "Decision",
  "Consequences",
  "Alternatives considered",
];
const REQUIRED_SECTION_COUNT = 3;

export const ADR_FILE_NAME_PATTERN = /^(\d{4})-([a-z0-9]+(?:-[a-z0-9]+)*)\.md$/;

export const ADR_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const ADR_ERROR_CODES = [
  "ADR_FILE_NAME_INVALID",
  "ADR_TOO_LARGE",
  "ADR_NOT_UTF8",
  "ADR_CONTROL_CHARACTER",
  "ADR_FRONTMATTER_MISSING",
  "ADR_FRONTMATTER_UNTERMINATED",
  "ADR_FRONTMATTER_INVALID",
  "ADR_FRONTMATTER_UNKNOWN_KEY",
  "ADR_FRONTMATTER_DUPLICATE_KEY",
  "ADR_STATUS_MISSING",
  "ADR_STATUS_INVALID",
  "ADR_DATE_MISSING",
  "ADR_DATE_INVALID",
  "ADR_SUPERSEDES_INVALID",
  "ADR_TITLE_MISSING",
  "ADR_TITLE_INVALID",
  "ADR_NUMBER_DUPLICATE",
] as const;

export type AdrErrorCode = (typeof ADR_ERROR_CODES)[number];

export const ADR_WARNING_CODES = [
  "ADR_SECTION_MISSING",
  "ADR_SECTION_ORDER",
  "ADR_SUPERSEDES_MISSING_TARGET",
  "ADR_SUPERSEDES_CYCLE",
  "ADR_SUPERSEDED_TWICE",
  "ADR_SUPERSEDED_WITHOUT_SUCCESSOR",
  "ADR_NUMBER_UNRESERVED",
  "ADR_SLUG_DIFFERS_FROM_RESERVATION",
  "ADR_RESERVATION_TAKEN",
] as const;

export type AdrWarningCode = (typeof ADR_WARNING_CODES)[number];

export type AdrError = { code: AdrErrorCode; message: string };
export type AdrWarning = { code: AdrWarningCode; message: string };

export type AdrFrontmatter = {
  status: AdrStatus;
  date: string;
  supersedes: number[];
};

export type ParsedAdrContent = AdrFrontmatter & {
  title: string;
  body: string;
  warnings: AdrWarning[];
};

export type ParsedAdrFile = ParsedAdrContent & { number: number; slug: string };

export type AdrFailure = { ok: false; errors: AdrError[] };

export type AdrResult<T> = { ok: true; adr: T } | AdrFailure;

export type AdrFileNameResult =
  | { ok: true; number: number; slug: string }
  | { ok: false; error: AdrError };

function assertAdrNumber(value: number): void {
  if (!Number.isInteger(value) || value < MIN_ADR_NUMBER || value > MAX_ADR_NUMBER) {
    throw new RangeError(
      `ADR numbers run from ${MIN_ADR_NUMBER} to ${MAX_ADR_NUMBER}; got ${value}.`,
    );
  }
}

export function padAdrNumber(value: number): string {
  assertAdrNumber(value);
  return String(value).padStart(4, "0");
}

export function formatAdrNumber(value: number): string {
  return `ADR-${padAdrNumber(value)}`;
}

export function adrFileName(value: number, slug: string): string {
  if (!isAdrSlug(slug)) throw new RangeError(`Not an ADR slug: ${quote(slug)}.`);
  return `${padAdrNumber(value)}-${slug}.md`;
}

export function adrFilePath(value: number, slug: string): string {
  return `${ADR_DIRECTORY}/${adrFileName(value, slug)}`;
}

export function isAdrSlug(value: string): boolean {
  return value.length <= MAX_ADR_SLUG_LENGTH && ADR_SLUG_PATTERN.test(value);
}

export function parseAdrIdentifier(input: string): number | null {
  const match = /^(?:adr-)?(\d{1,4})$/i.exec(input);
  if (!match?.[1]) return null;
  const value = Number(match[1]);
  return value >= MIN_ADR_NUMBER ? value : null;
}

const SLUGIFY_MAX_LENGTH = 60;

export function slugifyAdrTitle(title: string): string | null {
  const words = title
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 0);
  let slug = "";
  for (const word of words) {
    const next = slug === "" ? word : `${slug}-${word}`;
    if (next.length > SLUGIFY_MAX_LENGTH) {
      if (slug === "") slug = word.slice(0, SLUGIFY_MAX_LENGTH);
      break;
    }
    slug = next;
  }
  return slug === "" ? null : slug;
}

export function parseAdrFileName(fileName: string): AdrFileNameResult {
  const match = ADR_FILE_NAME_PATTERN.exec(fileName);
  const value = Number(match?.[1]);
  const slug = match?.[2];
  if (!slug || value < MIN_ADR_NUMBER || slug.length > MAX_ADR_SLUG_LENGTH) {
    return {
      ok: false,
      error: {
        code: "ADR_FILE_NAME_INVALID",
        message: `${quote(fileName)} is not an ADR file name. Use NNNN-slug.md: a number from 0001 to 9999, then lowercase words joined by hyphens (at most ${MAX_ADR_SLUG_LENGTH} characters).`,
      },
    };
  }
  return { ok: true, number: value, slug };
}

export function parseAdrFile(
  fileName: string,
  contents: string | Uint8Array,
): AdrResult<ParsedAdrFile> {
  const name = parseAdrFileName(fileName);
  const content = parseAdrContent(contents);
  const errors = [...(name.ok ? [] : [name.error]), ...(content.ok ? [] : content.errors)];
  if (!name.ok || !content.ok) return { ok: false, errors };
  return { ok: true, adr: { ...content.adr, number: name.number, slug: name.slug } };
}

export function parseAdrContent(contents: string | Uint8Array): AdrResult<ParsedAdrContent> {
  const decoded = decodeAdr(contents);
  if (!decoded.ok) return { ok: false, errors: [decoded.error] };
  const split = splitFrontmatter(decoded.text);
  if (!split.ok) return { ok: false, errors: [split.error] };

  const errors: AdrError[] = [];
  const frontmatter = readFrontmatter(split.frontmatterLines, errors);
  const body = decoded.text.slice(split.bodyStart);
  const scan = scanBody(body, split.bodyFirstLine);

  let title = "";
  if (!scan.title) {
    errors.push({
      code: "ADR_TITLE_MISSING",
      message: "The file has no title: add an H1 line, `# Title`, outside any code block.",
    });
  } else if (isBlankTitle(scan.title.text)) {
    errors.push({
      code: "ADR_TITLE_MISSING",
      message: `Line ${scan.title.line}: the title is blank.`,
    });
  } else {
    title = scan.title.text;
    const titleProblem = adrTitleProblem(title);
    if (titleProblem) {
      errors.push({
        code: "ADR_TITLE_INVALID",
        message: `Line ${scan.title.line}: the title ${titleProblem}`,
      });
    }
  }

  if (!frontmatter || errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    adr: { ...frontmatter, title, body, warnings: sectionWarnings(scan.sections) },
  };
}

type Decoded = { ok: true; text: string } | { ok: false; error: AdrError };

const utf8Encoder = new TextEncoder();

function decodeAdr(contents: string | Uint8Array): Decoded {
  const size =
    typeof contents === "string" ? utf8Encoder.encode(contents).byteLength : contents.byteLength;
  if (size > MAX_ADR_FILE_BYTES) {
    return {
      ok: false,
      error: {
        code: "ADR_TOO_LARGE",
        message: `The file is ${size} bytes; an ADR may be at most ${MAX_ADR_FILE_BYTES} bytes.`,
      },
    };
  }
  let text: string;
  if (typeof contents === "string") {
    if (!contents.isWellFormed()) return notUtf8();
    text = contents;
  } else {
    try {
      text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(contents);
    } catch {
      return notUtf8();
    }
  }
  const control = controlCharacterIndex(text);
  if (control !== -1) {
    const line = text.slice(0, control).split("\n").length;
    const code = text.charCodeAt(control).toString(16).toUpperCase().padStart(4, "0");
    return {
      ok: false,
      error: {
        code: "ADR_CONTROL_CHARACTER",
        message: `Line ${line} contains the control character U+${code}; an ADR may contain only tabs and line breaks.`,
      },
    };
  }
  return { ok: true, text: text.startsWith("\uFEFF") ? text.slice(1) : text };
}

function controlCharacterIndex(text: string): number {
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (
      (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) ||
      (code >= 0x7f && code <= 0x9f)
    ) {
      return index;
    }
  }
  return -1;
}

function notUtf8(): Decoded {
  return { ok: false, error: { code: "ADR_NOT_UTF8", message: "The file is not valid UTF-8." } };
}

type Line = { text: string; line: number };

type Split =
  | { ok: true; frontmatterLines: Line[]; bodyStart: number; bodyFirstLine: number }
  | { ok: false; error: AdrError };

function* lines(text: string, start = 0, firstLine = 1): Generator<Line & { end: number }> {
  let offset = start;
  let line = firstLine;
  while (offset < text.length) {
    const newline = text.indexOf("\n", offset);
    const end = newline === -1 ? text.length : newline + 1;
    let content = text.slice(offset, newline === -1 ? text.length : newline);
    if (newline !== -1 && content.endsWith("\r")) content = content.slice(0, -1);
    yield { text: content, line, end };
    offset = end;
    line += 1;
  }
}

function splitFrontmatter(text: string): Split {
  const frontmatterLines: Line[] = [];
  let opened = false;
  for (const current of lines(text)) {
    if (!opened) {
      if (trimBlanksEnd(current.text) !== "---") break;
      opened = true;
      continue;
    }
    if (trimBlanksEnd(current.text) === "---") {
      return {
        ok: true,
        frontmatterLines,
        bodyStart: current.end,
        bodyFirstLine: current.line + 1,
      };
    }
    frontmatterLines.push(current);
  }
  if (!opened) {
    return {
      ok: false,
      error: {
        code: "ADR_FRONTMATTER_MISSING",
        message: "The file must start with frontmatter: a `---` line on line 1.",
      },
    };
  }
  return {
    ok: false,
    error: {
      code: "ADR_FRONTMATTER_UNTERMINATED",
      message: "The frontmatter that opens on line 1 has no closing `---` line.",
    },
  };
}

const FRONTMATTER_KEYS = ["status", "date", "supersedes"] as const;
type FrontmatterKey = (typeof FRONTMATTER_KEYS)[number];

function isFrontmatterKey(key: string): key is FrontmatterKey {
  return (FRONTMATTER_KEYS as readonly string[]).includes(key);
}

function readFrontmatter(frontmatterLines: Line[], errors: AdrError[]): AdrFrontmatter | null {
  const errorCount = errors.length;
  const fail = (code: AdrErrorCode, line: number | null, message: string) => {
    errors.push({ code, message: line === null ? message : `Line ${line}: ${message}` });
  };

  const values = new Map<FrontmatterKey, Line>();
  for (const { text, line } of frontmatterLines) {
    const trimmed = trimBlanksEnd(text);
    if (trimmed === "") continue;
    const colon = trimmed.indexOf(":");
    const key = colon === -1 ? "" : trimmed.slice(0, colon);
    const rest = colon === -1 ? "" : trimmed.slice(colon + 1);
    if (isBlank(trimmed[0]) || key === "" || (rest !== "" && !isBlank(rest[0]))) {
      fail(
        "ADR_FRONTMATTER_INVALID",
        line,
        "frontmatter lines must be `key: value`, starting in the first column.",
      );
    } else if (!isFrontmatterKey(key)) {
      fail(
        "ADR_FRONTMATTER_UNKNOWN_KEY",
        line,
        `unknown frontmatter key ${quote(key)}. The keys are status, date and supersedes.`,
      );
    } else if (values.has(key)) {
      fail("ADR_FRONTMATTER_DUPLICATE_KEY", line, `${key} appears more than once.`);
    } else {
      values.set(key, { text: trimBlanksStart(rest), line });
    }
  }

  const statusLine = values.get("status");
  let status: AdrStatus | undefined;
  if (!statusLine) {
    fail("ADR_STATUS_MISSING", null, "The frontmatter has no status.");
  } else if (isAdrStatus(statusLine.text)) {
    status = statusLine.text;
  } else {
    fail("ADR_STATUS_INVALID", statusLine.line, statusProblem(statusLine.text) ?? "");
  }

  const dateLine = values.get("date");
  const dateError = dateLine && dateProblem(dateLine.text);
  if (!dateLine) fail("ADR_DATE_MISSING", null, "The frontmatter has no date.");
  else if (dateError) fail("ADR_DATE_INVALID", dateLine.line, dateError);

  const supersedesLine = values.get("supersedes");
  const supersedes = supersedesLine ? parseSupersedes(supersedesLine.text) : [];
  if (supersedesLine && typeof supersedes === "string") {
    fail("ADR_SUPERSEDES_INVALID", supersedesLine.line, supersedes);
  }

  if (errors.length > errorCount || !status || !dateLine || typeof supersedes === "string") {
    return null;
  }
  return { status, date: dateLine.text, supersedes };
}

export function isAdrStatus(value: string): value is AdrStatus {
  return (ADR_STATUSES as readonly string[]).includes(value);
}

function statusProblem(value: string): string | null {
  if (isAdrStatus(value)) return null;
  return `status ${quote(value)} is not one of ${ADR_STATUSES.join(", ")}.`;
}

function dateProblem(value: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  const year = Number(match?.[1]);
  const month = Number(match?.[2]);
  const day = Number(match?.[3]);
  if (!match || year < 1 || month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) {
    return `date ${quote(value)} is not a calendar date written YYYY-MM-DD.`;
  }
  return null;
}

function daysInMonth(year: number, month: number): number {
  if (month === 2) {
    const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    return leap ? 29 : 28;
  }
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

function parseSupersedes(value: string): number[] | string {
  const shape = "supersedes must be a list of ADR numbers such as [4] or [4, 7]";
  if (!value.startsWith("[") || !value.endsWith("]")) return `${shape}.`;
  const inner = trimBlanksEnd(trimBlanksStart(value.slice(1, -1)));
  if (inner === "") return `${shape}. Leave the key out when the ADR supersedes nothing.`;
  const numbers: number[] = [];
  for (const item of inner.split(",")) {
    const text = trimBlanksEnd(trimBlanksStart(item));
    if (!/^[1-9]\d{0,3}$/.test(text)) {
      return `${shape}, written without leading zeros, from 1 to ${MAX_ADR_NUMBER}; ${quote(text)} is not.`;
    }
    const number = Number(text);
    if (numbers.includes(number)) return `supersedes lists ${number} more than once.`;
    numbers.push(number);
  }
  return numbers;
}

type Heading = { text: string; line: number };

function scanBody(body: string, firstLine: number): { title?: Heading; sections: Heading[] } {
  let title: Heading | undefined;
  const sections: Heading[] = [];
  let fence: Fence | null = null;
  for (const { text, line } of lines(body, 0, firstLine)) {
    if (fence) {
      if (closesFence(text, fence)) fence = null;
      continue;
    }
    fence = opensFence(text);
    if (fence) continue;
    const heading = atxHeading(text);
    if (heading?.level === 1 && !title) title = { text: heading.text, line };
    if (heading?.level === 2) sections.push({ text: heading.text, line });
  }
  return title ? { title, sections } : { sections };
}

type Fence = { marker: "`" | "~"; length: number };

function indentOf(text: string): number {
  let indent = 0;
  while (indent < text.length && text[indent] === " ") indent += 1;
  return indent;
}

function runOf(text: string, start: number, char: string): number {
  let end = start;
  while (text[end] === char) end += 1;
  return end - start;
}

function opensFence(text: string): Fence | null {
  const indent = indentOf(text);
  if (indent > 3) return null;
  const marker = text[indent];
  if (marker !== "`" && marker !== "~") return null;
  const length = runOf(text, indent, marker);
  if (length < 3) return null;
  if (marker === "`" && text.indexOf("`", indent + length) !== -1) return null;
  return { marker, length };
}

function closesFence(text: string, fence: Fence): boolean {
  const indent = indentOf(text);
  if (indent > 3) return false;
  const length = runOf(text, indent, fence.marker);
  return length >= fence.length && trimBlanksEnd(text.slice(indent + length)) === "";
}

function atxHeading(text: string): { level: number; text: string } | null {
  const indent = indentOf(text);
  if (indent > 3) return null;
  const level = runOf(text, indent, "#");
  if (level < 1 || level > 6) return null;
  const after = indent + level;
  if (after < text.length && !isBlank(text[after])) return null;
  let content = trimBlanksEnd(text.slice(after));
  let hashes = content.length;
  while (hashes > 0 && content[hashes - 1] === "#") hashes -= 1;
  if (hashes < content.length && (hashes === 0 || isBlank(content[hashes - 1]))) {
    content = content.slice(0, hashes);
  }
  return { level, text: trimBlanksEnd(trimBlanksStart(content)) };
}

function sectionWarnings(sections: Heading[]): AdrWarning[] {
  const found: string[] = [];
  for (const { text } of sections) {
    if (ADR_SECTIONS.includes(text) && !found.includes(text)) found.push(text);
  }
  const warnings: AdrWarning[] = ADR_SECTIONS.slice(0, REQUIRED_SECTION_COUNT)
    .filter((section) => !found.includes(section))
    .map((section) => ({
      code: "ADR_SECTION_MISSING",
      message: `The file has no \`## ${section}\` section.`,
    }));
  const ordered = [...found].sort((a, b) => ADR_SECTIONS.indexOf(a) - ADR_SECTIONS.indexOf(b));
  if (found.some((section, index) => section !== ordered[index])) {
    warnings.push({
      code: "ADR_SECTION_ORDER",
      message: `The sections are in the order ${found.join(", ")}; ADR sections go in the order ${ADR_SECTIONS.join(", ")}.`,
    });
  }
  return warnings;
}

const CONTROL_CHARACTERS = /\p{Cc}/u;

function isBlankTitle(title: string): boolean {
  return title.trim() === "";
}

function adrTitleProblem(title: string): string | null {
  if (title.length > MAX_ADR_TITLE_LENGTH) {
    return `is ${title.length} characters; the limit is ${MAX_ADR_TITLE_LENGTH}.`;
  }
  if (CONTROL_CHARACTERS.test(title)) return "contains a tab or another control character.";
  return null;
}

export type AdrSetEntry = {
  number: number;
  path: string;
  status: AdrStatus;
  supersedes: readonly number[];
};

export type AdrSetProblem<C> = { number: number; code: C; message: string };

export type AdrSetValidation = {
  errors: AdrSetProblem<AdrErrorCode>[];
  warnings: AdrSetProblem<AdrWarningCode>[];
};

export function validateAdrSet(entries: readonly AdrSetEntry[]): AdrSetValidation {
  const errors: AdrSetProblem<AdrErrorCode>[] = [];
  const warnings: AdrSetProblem<AdrWarningCode>[] = [];
  const byNumber = new Map<number, AdrSetEntry>();
  const paths = new Map<number, string[]>();
  for (const entry of entries) {
    if (!byNumber.has(entry.number)) byNumber.set(entry.number, entry);
    paths.set(entry.number, [...(paths.get(entry.number) ?? []), entry.path]);
  }
  for (const [number, numberPaths] of paths) {
    if (numberPaths.length > 1) {
      errors.push({
        number,
        code: "ADR_NUMBER_DUPLICATE",
        message: `${numberPaths.length} files have the number ${formatAdrNumber(number)}: ${numberPaths.join(", ")}.`,
      });
    }
  }

  const supersededBy = new Map<number, number[]>();
  for (const entry of byNumber.values()) {
    for (const target of entry.supersedes) {
      if (!byNumber.has(target)) {
        warnings.push({
          number: entry.number,
          code: "ADR_SUPERSEDES_MISSING_TARGET",
          message: `${formatAdrNumber(entry.number)} supersedes ${formatAdrNumber(target)}, which does not exist.`,
        });
        continue;
      }
      supersededBy.set(target, [...(supersededBy.get(target) ?? []), entry.number]);
    }
  }

  for (const entry of byNumber.values()) {
    const successors = supersededBy.get(entry.number) ?? [];
    if (successors.length > 1) {
      warnings.push({
        number: entry.number,
        code: "ADR_SUPERSEDED_TWICE",
        message: `${formatAdrNumber(entry.number)} is superseded by more than one ADR: ${successors
          .sort((a, b) => a - b)
          .map(formatAdrNumber)
          .join(", ")}.`,
      });
    }
    if (entry.status === "superseded" && successors.length === 0) {
      warnings.push({
        number: entry.number,
        code: "ADR_SUPERSEDED_WITHOUT_SUCCESSOR",
        message: `${formatAdrNumber(entry.number)} has status superseded, but no ADR lists it in supersedes.`,
      });
    }
  }

  for (const cycle of supersedesCycles(byNumber)) {
    const names = cycle.map(formatAdrNumber).join(", ");
    for (const number of cycle) {
      warnings.push({
        number,
        code: "ADR_SUPERSEDES_CYCLE",
        message:
          cycle.length === 1
            ? `${formatAdrNumber(number)} lists itself in supersedes.`
            : `${formatAdrNumber(number)} is in a supersedes cycle: ${names}.`,
      });
    }
  }

  const byPosition = (a: { number: number }, b: { number: number }) => a.number - b.number;
  return { errors: errors.sort(byPosition), warnings: warnings.sort(byPosition) };
}

function supersedesCycles(byNumber: Map<number, AdrSetEntry>): number[][] {
  const index = new Map<number, number>();
  const lowLink = new Map<number, number>();
  const onStack = new Set<number>();
  const stack: number[] = [];
  const cycles: number[][] = [];
  let counter = 0;
  const targetsOf = (number: number) =>
    (byNumber.get(number)?.supersedes ?? []).filter((target) => byNumber.has(target));

  for (const root of byNumber.keys()) {
    if (index.has(root)) continue;
    const work: { number: number; next: number }[] = [{ number: root, next: 0 }];
    index.set(root, counter);
    lowLink.set(root, counter);
    counter += 1;
    stack.push(root);
    onStack.add(root);
    while (work.length > 0) {
      const frame = work[work.length - 1] as { number: number; next: number };
      const targets = targetsOf(frame.number);
      if (frame.next < targets.length) {
        const target = targets[frame.next] as number;
        frame.next += 1;
        if (!index.has(target)) {
          index.set(target, counter);
          lowLink.set(target, counter);
          counter += 1;
          stack.push(target);
          onStack.add(target);
          work.push({ number: target, next: 0 });
        } else if (onStack.has(target)) {
          lowLink.set(
            frame.number,
            Math.min(lowLink.get(frame.number) as number, index.get(target) as number),
          );
        }
        continue;
      }
      work.pop();
      const parent = work[work.length - 1];
      if (parent) {
        lowLink.set(
          parent.number,
          Math.min(lowLink.get(parent.number) as number, lowLink.get(frame.number) as number),
        );
      }
      if (lowLink.get(frame.number) !== index.get(frame.number)) continue;
      const component: number[] = [];
      let member: number | undefined;
      do {
        member = stack.pop() as number;
        onStack.delete(member);
        component.push(member);
      } while (member !== frame.number);
      if (component.length > 1 || targets.includes(frame.number)) {
        cycles.push(component.sort((a, b) => a - b));
      }
    }
  }
  return cycles;
}

export function serializeAdrFrontmatter(frontmatter: AdrFrontmatter): string {
  const supersedes =
    frontmatter.supersedes.length > 0 ? `supersedes: [${frontmatter.supersedes.join(", ")}]\n` : "";
  return `---\nstatus: ${frontmatter.status}\ndate: ${frontmatter.date}\n${supersedes}---\n`;
}

function checkFrontmatter(frontmatter: AdrFrontmatter): AdrError[] {
  const errors: AdrError[] = [];
  const status = statusProblem(frontmatter.status);
  if (status) errors.push({ code: "ADR_STATUS_INVALID", message: status });
  const date = dateProblem(frontmatter.date);
  if (date) errors.push({ code: "ADR_DATE_INVALID", message: date });
  if (frontmatter.supersedes.length > 0) {
    const supersedes = parseSupersedes(`[${frontmatter.supersedes.join(", ")}]`);
    if (typeof supersedes === "string") {
      errors.push({ code: "ADR_SUPERSEDES_INVALID", message: supersedes });
    }
  }
  return errors;
}

export type AdrTemplateInput = {
  title: string;
  date: string;
  supersedes?: readonly number[];
};

export function renderAdrTemplate(
  input: AdrTemplateInput,
): { ok: true; contents: string } | AdrFailure {
  const frontmatter: AdrFrontmatter = {
    status: "proposed",
    date: input.date,
    supersedes: [...(input.supersedes ?? [])],
  };
  const errors = checkFrontmatter(frontmatter);
  const title = input.title;
  const titleProblem =
    adrTitleProblem(title) ??
    (isBlankTitle(title) || atxHeading(`# ${title}`)?.text !== title
      ? "must not be empty, start or end with a space, or end with #."
      : null);
  if (titleProblem)
    errors.push({ code: "ADR_TITLE_INVALID", message: `The title ${titleProblem}` });
  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    contents: `${serializeAdrFrontmatter(frontmatter)}
# ${title}

## Context

Why a decision is needed. Link #1 and the implementing issue or PR.

## Decision

What was decided.

## Consequences

What becomes easier or harder, and what was verified.

## Alternatives considered

Rejected options and why. Omit when the rejection was obvious.
`,
  };
}

export function rewriteAdrFrontmatter(
  contents: string | Uint8Array,
  changes: Partial<AdrFrontmatter>,
): { ok: true; contents: string; adr: ParsedAdrContent } | AdrFailure {
  const current = parseAdrContent(contents);
  if (!current.ok) return current;
  const frontmatter: AdrFrontmatter = {
    status: changes.status ?? current.adr.status,
    date: changes.date ?? current.adr.date,
    supersedes: [...(changes.supersedes ?? current.adr.supersedes)],
  };
  const errors = checkFrontmatter(frontmatter);
  if (errors.length > 0) return { ok: false, errors };
  const rewritten = serializeAdrFrontmatter(frontmatter) + current.adr.body;
  const parsed = parseAdrContent(rewritten);
  if (!parsed.ok) return parsed;
  return { ok: true, contents: rewritten, adr: parsed.adr };
}

export async function adrContentSha256(contents: string | Uint8Array): Promise<string> {
  const bytes =
    typeof contents === "string" ? utf8Encoder.encode(contents) : new Uint8Array(contents);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function isBlank(char: string | undefined): boolean {
  return char === " " || char === "\t";
}

function trimBlanksStart(text: string): string {
  let start = 0;
  while (isBlank(text[start])) start += 1;
  return text.slice(start);
}

function trimBlanksEnd(text: string): string {
  let end = text.length;
  while (end > 0 && isBlank(text[end - 1])) end -= 1;
  return text.slice(0, end);
}

function quote(text: string): string {
  return JSON.stringify(text.length > 40 ? `${text.slice(0, 40)}…` : text);
}
