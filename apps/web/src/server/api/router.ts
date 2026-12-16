import {
  API_BASE_PATH,
  type ApiErrorCode,
  apiContract,
  MAX_ADR_UPLOAD_BODY_BYTES,
  MAX_BACKLOG_BODY_BYTES,
  MAX_MANAGEMENT_BODY_BYTES,
  USAGE_HEADER,
} from "@hivemind/contract";
import { describeFailure, ProjectAccessLostError } from "@hivemind/db";
import { OpenAPIGenerator } from "@orpc/openapi";
import { OpenAPIHandler, type OpenAPIHandlerOptions } from "@orpc/openapi/fetch";
import { ORPCError, onError } from "@orpc/server";
import { ZodToJsonSchemaConverter } from "@orpc/zod/zod4";
import {
  type EventStreamSettings,
  StreamEndedError,
  StreamLifecycle,
} from "../realtime/event-stream";
import { getAdr, listAdrs, reserveAdr, syncAdrs, uploadAdrContents } from "./adrs";
import { apiError } from "./authorize";
import { backlogHistory, changeBacklog, pickup, recommend } from "./backlog";
import { accessLostError } from "./coordination-auth";
import { listProjectEvents, listSessionEvents, streamProjectEvents } from "./events";
import { listOrganizations, me } from "./identity";
import { type ApiContext, api } from "./implementer";
import { createProjectKey, listProjectKeys, revokeProjectKey } from "./keys";
import {
  addTask,
  appendPlanLog,
  createPlan,
  getPlan,
  listPlanLog,
  listPlans,
  listPlanTasks,
  recordPlanDecision,
  setPlanStatus,
  updatePlan,
} from "./plans";
import { type ApiDeps, bearerToken, resolvePrincipal, withoutCredentials } from "./principal";
import { getProjectStatus } from "./project-status";
import { createProject, getProject, listProjects } from "./projects";
import {
  addSessionScope,
  checkSessionOverlaps,
  finalizeCollection,
  listSessionScopes,
  registerCollectionManifest,
  removeSessionScope,
  uploadCollectionBatch,
} from "./scopes";
import {
  appendScratchpadNote,
  archiveScratchpad,
  createScratchpad,
  getProjectBriefing,
  getScratchpad,
  listScratchpadNotes,
  listScratchpadRevisions,
  listScratchpads,
  pinScratchpad,
  updateScratchpad,
} from "./scratchpads";
import {
  attachSession,
  endSession,
  getSession,
  heartbeatSession,
  listSessionClaims,
  listSessions,
  startSession,
  updateSession,
} from "./sessions";
import { blockTask, claimTask, completeTask, releaseTask, startTask } from "./tasks";
import { recordUsage, usageReport } from "./usage";

export const router = api.router({
  me,
  organizations: { list: listOrganizations },
  projects: {
    list: listProjects,
    create: createProject,
    get: getProject,
    keys: { list: listProjectKeys, create: createProjectKey, revoke: revokeProjectKey },
    plans: {
      list: listPlans,
      create: createPlan,
      get: getPlan,
      update: updatePlan,
      setStatus: setPlanStatus,
      log: { list: listPlanLog, append: appendPlanLog },
      decisions: { record: recordPlanDecision },
      tasks: { list: listPlanTasks, add: addTask },
    },
    tasks: {
      claim: claimTask,
      release: releaseTask,
      start: startTask,
      block: blockTask,
      done: completeTask,
    },
    sessions: {
      list: listSessions,
      start: startSession,
      get: getSession,
      update: updateSession,
      heartbeat: heartbeatSession,
      attach: attachSession,
      end: endSession,
      claims: listSessionClaims,
      events: listSessionEvents,
      overlaps: checkSessionOverlaps,
      scopes: { list: listSessionScopes, add: addSessionScope, remove: removeSessionScope },
      collections: {
        manifest: registerCollectionManifest,
        batch: uploadCollectionBatch,
        finalize: finalizeCollection,
      },
    },
    events: { list: listProjectEvents, stream: streamProjectEvents },
    status: getProjectStatus,
    usage: { record: recordUsage, report: usageReport },
    adrs: {
      list: listAdrs,
      reserve: reserveAdr,
      get: getAdr,
      contents: uploadAdrContents,
      sync: syncAdrs,
    },
    backlog: { recommend, pickup, history: backlogHistory, change: changeBacklog },
    scratchpads: {
      list: listScratchpads,
      create: createScratchpad,
      get: getScratchpad,
      update: updateScratchpad,
      pin: pinScratchpad,
      archive: archiveScratchpad,
      notes: { list: listScratchpadNotes, append: appendScratchpadNote },
      revisions: listScratchpadRevisions,
    },
    briefing: getProjectBriefing,
  },
});

export const OPENAPI_DOCUMENT_PATH = `${API_BASE_PATH}/openapi.json`;

export function generateOpenAPIDocument() {
  return new OpenAPIGenerator({ schemaConverters: [new ZodToJsonSchemaConverter()] }).generate(
    apiContract,
    {
      info: {
        title: "hive-mind API",
        version: "1",
        description:
          "Every operation needs `Authorization: Bearer <token>`: a login session token from " +
          "the CLI's device login, or a Project key. Browser cookies are ignored.",
      },
      servers: [{ url: API_BASE_PATH }],
      components: {
        securitySchemes: { bearer: { type: "http", scheme: "bearer" } },
      },
      security: [{ bearer: [] }],
    },
  );
}

let openAPIDocument: ReturnType<typeof generateOpenAPIDocument> | undefined;

function handlerOptions(): OpenAPIHandlerOptions<ApiContext> {
  return {
    clientInterceptors: [
      async ({ next }) => {
        try {
          return await next();
        } catch (error) {
          throw error instanceof ProjectAccessLostError ? accessLostError(error) : error;
        }
      },
    ],
    interceptors: [
      onError((error) => {
        if (error instanceof StreamEndedError) return;
        if (!(error instanceof ORPCError) || error.status >= 500) {
          console.error(`/api/v1 request failed: ${describeFailure(error)}`);
        }
      }),
    ],
  };
}

const handler = new OpenAPIHandler(router, handlerOptions());

const streamHandler = new OpenAPIHandler(
  { projects: { events: { stream: streamProjectEvents } } },
  { ...handlerOptions(), eventIteratorKeepAliveEnabled: false },
);

const EVENT_STREAM_PATH = new RegExp(`^${API_BASE_PATH}/projects/[^/]+/events/stream$`);

const ADR_UPLOAD_PATH = new RegExp(`^${API_BASE_PATH}/projects/[^/]+/adrs/(?:contents|sync)$`);

const BACKLOG_PATH = new RegExp(`^${API_BASE_PATH}/projects/[^/]+/backlog$`);

function bodyLimitOf(method: string, pathname: string): number {
  if (method === "POST" && BACKLOG_PATH.test(pathname)) return MAX_BACKLOG_BODY_BYTES;
  return method === "POST" && ADR_UPLOAD_PATH.test(pathname)
    ? MAX_ADR_UPLOAD_BODY_BYTES
    : MAX_MANAGEMENT_BODY_BYTES;
}

export interface EventStreamHandlerOptions {
  eventStream?: Partial<EventStreamSettings>;
}

export async function serveEventStream(
  request: Request,
  prefix: `/${string}`,
  context: Omit<ApiContext, "eventStream">,
  options: EventStreamHandlerOptions = {},
): Promise<Response> {
  const lifecycle = new StreamLifecycle({
    settings: options.eventStream,
    requestSignal: request.signal,
  });
  try {
    const result = await streamHandler.handle(request, {
      prefix,
      context: { ...context, eventStream: lifecycle },
    });
    if (!result.matched) {
      lifecycle.end("done");
      return errorResponse("NOT_FOUND", "No such API route.");
    }
    const { response } = result;
    if (!response.body || !response.headers.get("content-type")?.startsWith("text/event-stream")) {
      lifecycle.end("done");
      return response;
    }
    const headers = new Headers(response.headers);
    headers.set("cache-control", "no-store");
    headers.set("x-accel-buffering", "no");
    return new Response(lifecycle.wrap(response.body), { status: response.status, headers });
  } catch (error) {
    lifecycle.end("done");
    throw error;
  }
}

export function createApiHandler(
  deps: () => ApiDeps,
  options: EventStreamHandlerOptions = {},
): (request: Request) => Promise<Response> {
  return async (request) => {
    try {
      const url = new URL(request.url);
      if (request.method === "GET" && url.pathname === OPENAPI_DOCUMENT_PATH) {
        openAPIDocument ??= generateOpenAPIDocument();
        return json(await openAPIDocument, 200);
      }

      const bounded = await withBoundedBody(request, bodyLimitOf(request.method, url.pathname));
      if (!bounded) return errorResponse("PAYLOAD_TOO_LARGE");

      if (!bearerToken(bounded.headers.get("authorization"))) return unauthorized();
      const resolved = deps();
      const principal = await resolvePrincipal(resolved, bounded);
      if (!principal) return unauthorized();

      const context = { ...resolved, principal, serverHeaders: withoutCredentials(bounded) };
      let response: Response;
      if (request.method === "GET" && EVENT_STREAM_PATH.test(url.pathname)) {
        response = await serveEventStream(bounded, API_BASE_PATH, context, options);
      } else {
        const result = await handler.handle(bounded, { prefix: API_BASE_PATH, context });
        if (!result.matched) return errorResponse("NOT_FOUND", "No such API route.");
        response = result.response;
      }
      response.headers.set("cache-control", "no-store");
      if (response.ok) response.headers.set(USAGE_HEADER, "1");
      if (response.status === 401) response.headers.set("www-authenticate", "Bearer");
      return response;
    } catch (error) {
      console.error(`/api/v1 request failed: ${describeFailure(error)}`);
      return errorResponse("INTERNAL_SERVER_ERROR");
    }
  };
}

function unauthorized(): Response {
  const response = errorResponse("UNAUTHORIZED");
  response.headers.set("www-authenticate", "Bearer");
  return response;
}

export function errorResponse(code: ApiErrorCode, message?: string): Response {
  const error = apiError(code, message);
  return json(error.toJSON(), error.status);
}

function json(body: unknown, status: number): Response {
  return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}

async function withBoundedBody(request: Request, limit: number): Promise<Request | null> {
  if (!request.body) return request;
  const declared = request.headers.get("content-length");
  if (declared !== null && Number(declared) > limit) return null;

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return new Request(request.url, {
    method: request.method,
    headers: request.headers,
    body: Buffer.concat(chunks),
    signal: request.signal,
  });
}
