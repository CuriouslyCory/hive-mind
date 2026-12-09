import { isAPIError } from "better-auth/api";
import type { Auth } from "./auth";

const MAX_USER_CODE_INPUT_LENGTH = 64;

export function normalizeUserCode(value: unknown): string | null {
  if (typeof value !== "string" || value.length > MAX_USER_CODE_INPUT_LENGTH) return null;
  const code = value.replace(/[^a-zA-Z0-9]/g, "").toUpperCase();
  return /^[A-Z0-9]{4,32}$/.test(code) ? code : null;
}

export function formatUserCode(code: string): string {
  return code.length === 8 ? `${code.slice(0, 4)}-${code.slice(4)}` : code;
}

export function cookieOnlyHeaders(source: Headers): Headers {
  const headers = new Headers(source);
  headers.delete("authorization");
  return headers;
}

const LOOPBACK_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function isSameOriginRequest(headers: Headers): boolean {
  const origin = headers.get("origin");
  if (!origin) return false;
  const fetchSite = headers.get("sec-fetch-site");
  if (fetchSite && fetchSite !== "same-origin") return false;

  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  const secure =
    url.protocol === "https:" || (url.protocol === "http:" && LOOPBACK_HOSTNAMES.has(url.hostname));
  const host = (headers.get("x-forwarded-host") ?? headers.get("host"))?.split(",")[0]?.trim();
  return secure && Boolean(host) && url.host === host?.toLowerCase();
}

export type DeviceRequestView =
  | { kind: "review"; userCode: string; clientId: string }
  | { kind: "decided"; status: "approved" | "denied" }
  | { kind: "unavailable" }
  | { kind: "invalid" }
  | { kind: "expired" };

export async function viewDeviceRequest(
  auth: Auth,
  requestHeaders: Headers,
  rawUserCode: unknown,
): Promise<DeviceRequestView> {
  const userCode = normalizeUserCode(rawUserCode);
  if (!userCode) return { kind: "invalid" };
  try {
    const request = await auth.api.deviceVerify({
      headers: cookieOnlyHeaders(requestHeaders),
      query: { user_code: userCode },
    });
    if (!request.client_id) return { kind: "unavailable" };
    if (request.status === "approved" || request.status === "denied") {
      return { kind: "decided", status: request.status };
    }
    if (request.status !== "pending") return { kind: "unavailable" };
    return { kind: "review", userCode, clientId: request.client_id };
  } catch (error) {
    const failure = deviceFailure(error);
    if (failure === "expired" || failure === "invalid") return { kind: failure };
    throw error;
  }
}

export type DeviceDecision = "approve" | "deny";

export type DecisionFailure =
  | "cross-origin"
  | "signed-out"
  | "invalid"
  | "expired"
  | "already-decided"
  | "not-reviewed"
  | "other-user";

export type DecisionResult =
  | { kind: "approved" }
  | { kind: "denied" }
  | { kind: "error"; reason: DecisionFailure };

export async function decideDeviceRequest(
  auth: Auth,
  requestHeaders: Headers,
  rawUserCode: unknown,
  decision: DeviceDecision,
): Promise<DecisionResult> {
  if (!isSameOriginRequest(requestHeaders)) return { kind: "error", reason: "cross-origin" };
  const userCode = normalizeUserCode(rawUserCode);
  if (!userCode) return { kind: "error", reason: "invalid" };

  const headers = cookieOnlyHeaders(requestHeaders);
  if (!(await auth.api.getSession({ headers }))) return { kind: "error", reason: "signed-out" };
  try {
    if (decision === "approve") {
      await auth.api.deviceApprove({ headers, body: { userCode } });
      return { kind: "approved" };
    }
    await auth.api.deviceDeny({ headers, body: { userCode } });
    return { kind: "denied" };
  } catch (error) {
    const reason = deviceFailure(error);
    if (reason) return { kind: "error", reason };
    throw error;
  }
}

function deviceFailure(error: unknown): DecisionFailure | undefined {
  if (!isAPIError(error)) return undefined;
  const body: unknown = error.body;
  if (typeof body !== "object" || body === null) return undefined;
  const code = "error" in body ? body.error : undefined;
  const description = "error_description" in body ? body.error_description : undefined;
  switch (code) {
    case "expired_token":
      return "expired";
    case "access_denied":
      return "other-user";
    case "unauthorized":
      return "signed-out";
    case "invalid_request":
      if (description === "Invalid user code") return "invalid";
      if (description === "Device code already processed") return "already-decided";
      if (typeof description === "string" && description.startsWith("Device code has not been")) {
        return "not-reviewed";
      }
      return undefined;
    default:
      return undefined;
  }
}
