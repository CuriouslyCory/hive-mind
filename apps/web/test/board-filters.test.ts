import { describe, expect, it } from "vitest";
import { isCurrentSection } from "../src/app/(app)/_components/project-nav";
import { liveUpdateScopeKey, shouldRefreshFor } from "../src/lib/project-event-filters";
import type { StreamEvent } from "../src/lib/project-event-stream";

const PAD = "4b1a1c39-5b5e-4c0e-9d5e-0c0c0c0c0c01";
const OTHER = "4b1a1c39-5b5e-4c0e-9d5e-0c0c0c0c0c02";

function event(type: string, payload: unknown = {}): StreamEvent {
  return {
    id: crypto.randomUUID(),
    type,
    projectId: crypto.randomUUID(),
    seq: "1",
    writerXid: "1",
    actorSessionId: null,
    planId: null,
    taskId: null,
    sessionId: null,
    payload,
  };
}

describe("scratchpad live updates", () => {
  const scope = { kind: "scratchpad", scratchpadId: PAD } as const;

  it("refresh a scratchpad page only for its own scratchpad Events", () => {
    expect(shouldRefreshFor(scope, event("scratchpad.note_appended", { scratchpadId: PAD }))).toBe(
      true,
    );
    expect(shouldRefreshFor(scope, event("scratchpad.updated", { scratchpadId: OTHER }))).toBe(
      false,
    );
    expect(shouldRefreshFor(scope, event("task.claimed"))).toBe(false);
  });

  it("refresh for an Event type this build does not know", () => {
    expect(shouldRefreshFor(scope, event("event.unavailable"))).toBe(true);
    expect(shouldRefreshFor({ kind: "scratchpads" }, event("event.unavailable"))).toBe(true);
  });

  it("refresh the scratchpad list for any scratchpad Event", () => {
    expect(shouldRefreshFor({ kind: "scratchpads" }, event("scratchpad.created"))).toBe(true);
    expect(shouldRefreshFor({ kind: "scratchpads" }, event("backlog.changed"))).toBe(false);
  });

  it("key scopes by their scratchpad", () => {
    expect(liveUpdateScopeKey(scope)).not.toBe(
      liveUpdateScopeKey({ kind: "scratchpad", scratchpadId: OTHER }),
    );
  });
});

describe("Project section navigation", () => {
  it("marks exact sections and section prefixes", () => {
    expect(isCurrentSection("/projects/p", { href: "/projects/p", exact: true })).toBe(true);
    expect(isCurrentSection("/projects/p/threads", { href: "/projects/p", exact: true })).toBe(
      false,
    );
    expect(isCurrentSection("/projects/p/pads/x", { href: "/projects/p/pads", exact: false })).toBe(
      true,
    );
  });
});

describe("Project section navigation outside a router", () => {
  it("marks nothing when there is no pathname", () => {
    expect(isCurrentSection(null, { href: "/projects/p", exact: true })).toBe(false);
  });
});
