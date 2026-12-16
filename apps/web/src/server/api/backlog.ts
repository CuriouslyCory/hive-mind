import {
  BacklogError,
  changeBacklog as change,
  backlogHistory as history,
  pickupWork,
  recommendWork,
} from "@hivemind/db";
import { apiError } from "./authorize";
import { authorizeProject, coordinationError, lifecycleError } from "./coordination-auth";
import { toEventDto } from "./coordination-dto";
import { api } from "./implementer";

export const BACKLOG_READ = [
  "scratchpad:read",
  "plan:read",
  "task:read",
  "session:read",
  "event:read",
] as const;

export const changeBacklog = api.projects.backlog.change.handler(
  async ({ input, context: { db, principal } }) => {
    const access = await authorizeProject(db, principal, input.id, [
      ...BACKLOG_READ,
      "scratchpad:write",
      "plan:write",
      "task:write",
    ]);
    try {
      const result = await change(db, {
        projectId: input.id,
        principal: access.principal,
        sessionId: input.sessionId,
        expectedRevision: input.expectedRevision,
        change: input.change,
      });
      if (result.status !== "ok") throw coordinationError(result);
      return { revision: result.revision, changed: result.changed };
    } catch (error) {
      if (error instanceof BacklogError) throw apiError(error.code, error.message);
      throw error;
    }
  },
);
export const backlogHistory = api.projects.backlog.history.handler(
  async ({ input, context: { db, principal } }) => {
    await authorizeProject(db, principal, input.id, BACKLOG_READ);
    const row = await history(db, input.id, input.revision);
    if (!row) throw apiError("NOT_FOUND", "Backlog revision not found.");
    const event = toEventDto(row.event);
    if (event.type !== "backlog.changed") throw new Error("Invalid backlog Event");
    return {
      revision: row.revision,
      snapshot: row.snapshot,
      eventId: event.id,
      actor: event.actor,
      actorSessionId: event.actorSessionId,
      createdAt: event.createdAt,
      op: event.payload.op,
      stepKey: event.payload.stepKey,
      key: event.payload.key,
    };
  },
);

export const recommend = api.projects.backlog.recommend.handler(
  async ({ input, context: { db, principal } }) => {
    await authorizeProject(db, principal, input.id, [...BACKLOG_READ, "scope:read"]);
    return recommendWork(db, input.id, input.limit);
  },
);
export const pickup = api.projects.backlog.pickup.handler(
  async ({ input, context: { db, principal } }) => {
    const access = await authorizeProject(db, principal, input.id, [
      ...BACKLOG_READ,
      "scope:read",
      "task:write",
      "session:write",
      "scope:write",
    ]);
    try {
      const { id, ...request } = input;
      const result = await pickupWork(db, {
        ...request,
        projectId: id,
        principal: access.principal,
      });
      if (result.status !== "ok") throw lifecycleError(result, () => apiError("NOT_FOUND"));
      return result.data;
    } catch (error) {
      if (error instanceof BacklogError) throw apiError(error.code, error.message);
      throw error;
    }
  },
);
