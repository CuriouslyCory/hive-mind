import { decodeFeedCursor, type FeedPosition } from "@hivemind/contract";
import { type Db, type EventFilter, listEvents, projectHasSession } from "@hivemind/db";
import { openEventStream } from "../realtime/event-stream";
import { recheckStreamAccess } from "../realtime/stream-access";
import { apiError } from "./authorize";
import { authorizeProject, sessionNotFound } from "./coordination-auth";
import { toEventDto } from "./coordination-dto";
import { api } from "./implementer";
import { decodeKeysetCursor, encodeKeysetCursor, SEQ_POSITION } from "./keyset";
import { pageLimit } from "./pagination";

export async function listEventPage(
  db: Db,
  projectId: string,
  filter: EventFilter,
  input: { limit?: number; cursor?: string },
) {
  const scope = [
    "events",
    projectId,
    filter.kind,
    filter.kind === "plan" ? filter.planId : filter.kind === "session" ? filter.sessionId : null,
  ];
  const limit = pageLimit(input.limit);
  const beforeSeq = input.cursor
    ? decodeKeysetCursor(scope, input.cursor, [SEQ_POSITION])[0]
    : undefined;
  const page = await listEvents(db, { projectId, filter, limit, beforeSeq });
  const last = page.items.at(-1);
  return {
    items: page.items.map(toEventDto),
    nextCursor: page.hasMore && last ? encodeKeysetCursor(scope, [last.seq]) : null,
  };
}

export const listProjectEvents = api.projects.events.list.handler(
  async ({ input, context: { principal, db } }) => {
    await authorizeProject(db, principal, input.id, ["event:read"]);
    return listEventPage(db, input.id, { kind: "project" }, input);
  },
);

export function streamStart(
  projectId: string,
  lastEventId: string | undefined,
  cursor: string | undefined,
): FeedPosition | null {
  const presented = lastEventId ?? cursor;
  if (presented === undefined) return null;
  const decoded = decodeFeedCursor(presented, projectId);
  if (!decoded.ok) throw invalidStreamCursor();
  return decoded.position;
}

export const streamProjectEvents = api.projects.events.stream.handler(
  async ({ input, lastEventId, context: { principal, db, eventStream } }) => {
    await authorizeProject(db, principal, input.id, ["event:read"]);
    const start = streamStart(input.id, lastEventId, input.cursor);
    if (!eventStream) {
      throw new Error("The Event stream is served only through serveEventStream (router.ts).");
    }
    const frames = await openEventStream({
      db,
      projectId: input.id,
      start,
      lifecycle: eventStream,
      authorize: (executor) => recheckStreamAccess(executor, principal, input.id),
    });
    if (!frames) throw invalidStreamCursor();
    return frames;
  },
);

function invalidStreamCursor() {
  return apiError("BAD_REQUEST", "The cursor is not one this Project's Event stream issued.");
}

export const listSessionEvents = api.projects.sessions.events.handler(
  async ({ input, context: { principal, db } }) => {
    await authorizeProject(db, principal, input.id, ["session:read", "event:read"]);
    if (!(await projectHasSession(db, input.id, input.sessionId))) throw sessionNotFound();
    return listEventPage(db, input.id, { kind: "session", sessionId: input.sessionId }, input);
  },
);
