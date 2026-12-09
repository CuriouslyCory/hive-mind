import {
  API_ERROR_CODES,
  API_ERRORS,
  type ExitCode,
  exitCodeForErrorCode,
} from "@hivemind/contract";

export const CLI_ERROR_CODES = {
  usage: "USAGE_ERROR",
  invalidServer: "INVALID_SERVER",
  network: "NETWORK_ERROR",
  timeout: "TIMEOUT",
  redirect: "UNEXPECTED_REDIRECT",
  invalidResponse: "INVALID_RESPONSE",
  credentialStore: "CREDENTIAL_STORE_ERROR",
  io: "IO_ERROR",
  adrInvalid: "ADR_INVALID",
  loginExpired: "LOGIN_EXPIRED",
  loginFailed: "LOGIN_FAILED",
  revocationFailed: "REVOCATION_FAILED",
  terminalRequired: "TERMINAL_REQUIRED",
  cancelled: "CANCELLED",
  internal: "INTERNAL_ERROR",
} as const;

const DEFINITIVE_FAILURE_CODES: ReadonlySet<string> = new Set([
  ...API_ERROR_CODES.filter((code) => API_ERRORS[code].status < 500),
  CLI_ERROR_CODES.usage,
  CLI_ERROR_CODES.invalidServer,
  CLI_ERROR_CODES.credentialStore,
  CLI_ERROR_CODES.io,
]);

export function isUncertainOutcome(error: unknown): boolean {
  return !(isCliError(error) && DEFINITIVE_FAILURE_CODES.has(error.code));
}

export interface CliErrorOptions {
  hint?: string;
  cause?: unknown;
}

export class CliError extends Error {
  readonly code: string;
  readonly hint: string | undefined;

  constructor(code: string, message: string, options: CliErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "CliError";
    this.code = code;
    this.hint = options.hint;
  }

  get exitCode(): ExitCode {
    return exitCodeForErrorCode(this.code);
  }
}

export function isCliError(error: unknown): error is CliError {
  return error instanceof CliError;
}

export function usageError(message: string, hint?: string): CliError {
  return new CliError(CLI_ERROR_CODES.usage, message, { hint });
}
