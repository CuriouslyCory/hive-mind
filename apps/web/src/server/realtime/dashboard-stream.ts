import { describeFailure } from "@hivemind/db";
import { type ApiDeps, withoutCredentials } from "../api/principal";
import { type EventStreamHandlerOptions, errorResponse, serveEventStream } from "../api/router";
import { resolveCookiePrincipal } from "./stream-access";

export const DASHBOARD_API_PREFIX = "/api/dashboard";

export function createDashboardEventStreamHandler(
  deps: () => ApiDeps,
  options: EventStreamHandlerOptions = {},
): (request: Request) => Promise<Response> {
  return async (request) => {
    try {
      if (request.method !== "GET") return errorResponse("NOT_FOUND", "No such API route.");
      const resolved = deps();
      const principal = await resolveCookiePrincipal(resolved.auth, request);
      if (!principal) return errorResponse("UNAUTHORIZED");
      const response = await serveEventStream(
        request,
        DASHBOARD_API_PREFIX,
        { ...resolved, principal, serverHeaders: withoutCredentials(request) },
        options,
      );
      response.headers.set("cache-control", "no-store");
      return response;
    } catch (error) {
      console.error(`Dashboard Event stream request failed: ${describeFailure(error)}`);
      return errorResponse("INTERNAL_SERVER_ERROR");
    }
  };
}
