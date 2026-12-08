export const API_ERROR_CODES = [
  "BAD_REQUEST",
  "UNAUTHORIZED",
  "FORBIDDEN",
  "NOT_FOUND",
  "CONFLICT",
  "PAYLOAD_TOO_LARGE",
  "INTERNAL_SERVER_ERROR",
] as const;

export type ApiErrorCode = (typeof API_ERROR_CODES)[number];

export const EXIT_CODES = {
  ok: 0,
  error: 1,
  conflict: 2,
  auth: 3,
  notFound: 4,
} as const;

export type ExitCode = (typeof EXIT_CODES)[keyof typeof EXIT_CODES];

export const API_ERRORS = {
  BAD_REQUEST: {
    status: 400,
    exitCode: EXIT_CODES.error,
    message: "The request is invalid.",
  },
  UNAUTHORIZED: {
    status: 401,
    exitCode: EXIT_CODES.auth,
    message: "Authentication is missing, invalid or expired.",
  },
  FORBIDDEN: {
    status: 403,
    exitCode: EXIT_CODES.auth,
    message: "The credential is not allowed to perform this operation.",
  },
  NOT_FOUND: {
    status: 404,
    exitCode: EXIT_CODES.notFound,
    message: "The resource does not exist or is not accessible.",
  },
  CONFLICT: {
    status: 409,
    exitCode: EXIT_CODES.conflict,
    message: "The request conflicts with existing data.",
  },
  PAYLOAD_TOO_LARGE: {
    status: 413,
    exitCode: EXIT_CODES.error,
    message: "The request body is too large.",
  },
  INTERNAL_SERVER_ERROR: {
    status: 500,
    exitCode: EXIT_CODES.error,
    message: "The server failed to handle the request.",
  },
} as const satisfies Record<ApiErrorCode, { status: number; exitCode: ExitCode; message: string }>;

export const apiErrorMap = Object.fromEntries(
  API_ERROR_CODES.map((code) => [
    code,
    { status: API_ERRORS[code].status, message: API_ERRORS[code].message },
  ]),
) as { [K in ApiErrorCode]: { status: (typeof API_ERRORS)[K]["status"]; message: string } };

export function isApiErrorCode(code: string): code is ApiErrorCode {
  return Object.hasOwn(API_ERRORS, code);
}

export function httpStatusForErrorCode(code: string): number {
  return isApiErrorCode(code) ? API_ERRORS[code].status : API_ERRORS.INTERNAL_SERVER_ERROR.status;
}

export function exitCodeForErrorCode(code: string): ExitCode {
  return isApiErrorCode(code) ? API_ERRORS[code].exitCode : EXIT_CODES.error;
}

export const MAX_MANAGEMENT_BODY_BYTES = 16 * 1024;
