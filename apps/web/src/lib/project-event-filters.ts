import { EVENT_TYPES } from "@hivemind/contract";
import type { StreamEvent } from "./project-event-stream";

export type LiveUpdateScope =
  | { kind: "project" }
  | {
      kind: "plan";
      planId: string;
      taskIds?: readonly string[];
      sessionIds?: readonly string[];
    }
  | { kind: "session"; sessionId: string; taskId?: string | null }
  | { kind: "adrs" }
  | { kind: "adr"; number: number }
  | { kind: "scratchpads" }
  | { kind: "scratchpad"; scratchpadId: string };

const KNOWN_EVENT_TYPES: ReadonlySet<string> = new Set(EVENT_TYPES);

export function isKnownEventType(type: string): boolean {
  return KNOWN_EVENT_TYPES.has(type);
}

export function affectsProjectOverview(_event: StreamEvent): boolean {
  return true;
}

function previousPlanId(event: StreamEvent): unknown {
  const payload = event.payload;
  return typeof payload === "object" && payload !== null && "previousPlanId" in payload
    ? payload.previousPlanId
    : undefined;
}

export function affectsPlan(
  event: StreamEvent,
  scope: { planId: string; taskIds?: readonly string[]; sessionIds?: readonly string[] },
): boolean {
  if (!isKnownEventType(event.type)) return true;
  if (
    event.type === "backlog.changed" ||
    event.type.startsWith("adr.") ||
    event.type.startsWith("scratchpad.")
  )
    return false;
  if (event.planId === scope.planId) return true;
  if (event.taskId !== null && scope.taskIds?.includes(event.taskId)) return true;
  if (event.type === "session.attached" && previousPlanId(event) === scope.planId) return true;
  const sessions = scope.sessionIds ?? [];
  return (
    (event.sessionId !== null && sessions.includes(event.sessionId)) ||
    (event.actorSessionId !== null && sessions.includes(event.actorSessionId))
  );
}

export function affectsSession(
  event: StreamEvent,
  scope: { sessionId: string; taskId?: string | null },
): boolean {
  if (!isKnownEventType(event.type)) return true;
  if (event.sessionId === scope.sessionId || event.actorSessionId === scope.sessionId) return true;
  return Boolean(scope.taskId) && event.taskId === scope.taskId;
}

function payloadNumber(event: StreamEvent): unknown {
  const payload = event.payload;
  return typeof payload === "object" && payload !== null && "number" in payload
    ? payload.number
    : undefined;
}

export function affectsAdrList(event: StreamEvent): boolean {
  if (!isKnownEventType(event.type)) return true;
  return event.type.startsWith("adr.");
}

export function affectsAdr(event: StreamEvent, scope: { number: number }): boolean {
  if (!isKnownEventType(event.type)) return true;
  if (event.type === "adr.synced") return true;
  return event.type === "adr.reserved" && payloadNumber(event) === scope.number;
}

function payloadScratchpadId(event: StreamEvent): unknown {
  const payload = event.payload;
  return typeof payload === "object" && payload !== null && "scratchpadId" in payload
    ? payload.scratchpadId
    : undefined;
}

export function affectsScratchpadList(event: StreamEvent): boolean {
  if (!isKnownEventType(event.type)) return true;
  return event.type.startsWith("scratchpad.");
}

export function affectsScratchpad(event: StreamEvent, scope: { scratchpadId: string }): boolean {
  if (!isKnownEventType(event.type)) return true;
  return event.type.startsWith("scratchpad.") && payloadScratchpadId(event) === scope.scratchpadId;
}

export function shouldRefreshFor(scope: LiveUpdateScope, event: StreamEvent): boolean {
  switch (scope.kind) {
    case "project":
      return affectsProjectOverview(event);
    case "plan":
      return affectsPlan(event, scope);
    case "session":
      return affectsSession(event, scope);
    case "adrs":
      return affectsAdrList(event);
    case "adr":
      return affectsAdr(event, scope);
    case "scratchpads":
      return affectsScratchpadList(event);
    case "scratchpad":
      return affectsScratchpad(event, scope);
  }
}

function sortedIds(ids: readonly string[] | undefined): string[] {
  return [...new Set(ids ?? [])].sort();
}

export function liveUpdateScopeKey(scope: LiveUpdateScope): string {
  switch (scope.kind) {
    case "project":
      return JSON.stringify(["project"]);
    case "plan":
      return JSON.stringify([
        "plan",
        scope.planId,
        sortedIds(scope.taskIds),
        sortedIds(scope.sessionIds),
      ]);
    case "session":
      return JSON.stringify(["session", scope.sessionId, scope.taskId ?? null]);
    case "adrs":
      return JSON.stringify(["adrs"]);
    case "adr":
      return JSON.stringify(["adr", scope.number]);
    case "scratchpads":
      return JSON.stringify(["scratchpads"]);
    case "scratchpad":
      return JSON.stringify(["scratchpad", scope.scratchpadId]);
  }
}
