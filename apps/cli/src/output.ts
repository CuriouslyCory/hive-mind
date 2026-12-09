import {
  type CliEnvelope,
  type CliErrorEnvelope,
  errorEnvelope,
  successEnvelope,
} from "@hivemind/contract";
import { redact } from "./redact.ts";

export interface OutputStream {
  write(chunk: string): unknown;
  isTTY?: boolean;
}

function isUnsafe(code: number): boolean {
  return (
    code <= 0x1f ||
    (code >= 0x7f && code <= 0x9f) ||
    code === 0x2028 ||
    code === 0x2029 ||
    (code >= 0x202a && code <= 0x202e) ||
    (code >= 0x2066 && code <= 0x2069)
  );
}

const NAMED_ESCAPES: Readonly<Record<number, string>> = { 9: "\\t", 10: "\\n", 13: "\\r" };

export function escapeTerminal(text: string): string {
  let result = "";
  let start = 0;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (!isUnsafe(code)) continue;
    const replacement =
      NAMED_ESCAPES[code] ??
      (code <= 0xff
        ? `\\x${code.toString(16).padStart(2, "0")}`
        : `\\u${code.toString(16).padStart(4, "0")}`);
    result += text.slice(start, index) + replacement;
    start = index + 1;
  }
  return start === 0 ? text : result + text.slice(start);
}

export function safeLine(text: string): string {
  return escapeTerminal(redact(text));
}

export interface Reporter {
  info(line: string): void;
  warn(line: string): void;
}

export function createReporter(stderr: OutputStream): Reporter {
  return {
    info: (line) => stderr.write(`${safeLine(line)}\n`),
    warn: (line) => stderr.write(`warning: ${safeLine(line)}\n`),
  };
}

const RAW_IN_JSON = /[\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;

export function stringifyForTerminal(value: unknown): string {
  return JSON.stringify(value).replace(
    RAW_IN_JSON,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

export function writeEnvelope(stdout: OutputStream, envelope: CliEnvelope<unknown>): void {
  stdout.write(`${stringifyForTerminal(envelope)}\n`);
}

export function writeSuccess(
  stdout: OutputStream,
  options: { json: boolean; command: string; data: unknown; human: readonly string[] },
): void {
  if (options.json) {
    writeEnvelope(stdout, successEnvelope(options.command, options.data));
    return;
  }
  for (const line of options.human) stdout.write(`${escapeTerminal(line)}\n`);
}

export interface PrintableError {
  code: string;
  message: string;
  hint?: string | undefined;
}

export function errorEnvelopeFor(command: string, error: PrintableError): CliErrorEnvelope {
  const message = error.hint ? `${error.message} ${error.hint}` : error.message;
  return errorEnvelope(command, { code: error.code, message: redact(message).slice(0, 4096) });
}

export function writeError(
  streams: { stdout: OutputStream; stderr: OutputStream },
  options: { json: boolean; command: string; error: PrintableError },
): void {
  if (options.json) {
    writeEnvelope(streams.stdout, errorEnvelopeFor(options.command, options.error));
    return;
  }
  streams.stderr.write(`hivemind: ${safeLine(options.error.message)}\n`);
  if (options.error.hint) streams.stderr.write(`  ${safeLine(options.error.hint)}\n`);
}
