import { apiContract } from "@hivemind/contract";
import { implement } from "@orpc/server";
import type { StreamLifecycle } from "../realtime/event-stream";
import type { ApiDeps, ApiPrincipal } from "./principal";

export interface ApiContext extends ApiDeps {
  principal: ApiPrincipal;
  serverHeaders: Headers;
  eventStream?: StreamLifecycle;
}

export const api = implement(apiContract).$context<ApiContext>();
