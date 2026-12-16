import {
  formatAdrNumber,
  MAX_ADR_NUMBER,
  MIN_ADR_NUMBER,
  UNAVAILABLE_EVENT_TYPE,
} from "@hivemind/contract";

export interface EventText {
  text: string;
  markdown: string | null;
}

type Payload = Record<string, unknown>;

function asPayload(value: unknown): Payload {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Payload)
    : {};
}

function str(payload: Payload, key: string): string | null {
  const value = payload[key];
  return typeof value === "string" ? value : null;
}

function num(payload: Payload, key: string): number | null {
  const value = payload[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function strings(payload: Payload, key: string): string[] {
  const value = payload[key];
  return Array.isArray(value) ? value.filter((item) => typeof item === "string") : [];
}

const MAX_LISTED_PATHS = 16;

function quoted(value: string | null): string {
  return value === null ? "" : ` "${value}"`;
}

function change(from: string | null, to: string | null): string {
  if (from && to) return ` from ${from} to ${to}`;
  if (to) return ` to ${to}`;
  return "";
}

export function describeEvent(type: string, rawPayload: unknown): EventText {
  const payload = asPayload(rawPayload);
  const text = (value: string): EventText => ({ text: value, markdown: null });
  switch (type) {
    case "plan.created":
      return text(`Created Plan ${str(payload, "key") ?? ""}${quoted(str(payload, "title"))}`);
    case "plan.updated": {
      const parts: string[] = [];
      const title = str(payload, "title");
      if (title !== null) parts.push(`renamed the Plan to "${title}"`);
      if (payload.bodyChanged === true) parts.push("edited the Plan body");
      return text(parts.length > 0 ? capitalize(parts.join(" and ")) : "Updated the Plan");
    }
    case "plan.status_changed":
      return text(`Changed the Plan status${change(str(payload, "from"), str(payload, "to"))}`);
    case "plan.log_appended":
      return { text: "Added a log entry", markdown: str(payload, "message") };
    case "plan.decision_recorded": {
      const decision = str(payload, "text");
      return text(decision ? `Recorded a decision: ${decision}` : "Recorded a decision");
    }
    case "task.added": {
      const position = num(payload, "position");
      return text(
        `Added Task${position === null ? "" : ` ${position}`}${quoted(str(payload, "title"))}`,
      );
    }
    case "task.claimed":
      return text(
        str(payload, "stolenFromSessionId")
          ? "Claimed the Task, taking it over from another Session"
          : "Claimed the Task",
      );
    case "task.released": {
      const reason = str(payload, "reason");
      return text(`Released the Task claim${reason ? ` (${reason.replaceAll("_", " ")})` : ""}`);
    }
    case "task.started":
      return text("Started the Task");
    case "task.blocked": {
      const reason = str(payload, "reason");
      return text(`Blocked the Task${reason ? `: ${reason}` : ""}`);
    }
    case "task.done":
      return text("Finished the Task");
    case "session.started": {
      const intent = str(payload, "intent");
      return text(`Started the Session${intent ? `: ${intent}` : ""}`);
    }
    case "session.updated": {
      const fields = strings(payload, "fields");
      return text(`Updated the Session${fields.length > 0 ? ` (${fields.join(", ")})` : ""}`);
    }
    case "session.attached":
      return text("Changed the Session's focus");
    case "session.heartbeat":
      return text(`Heartbeat${change(str(payload, "from"), str(payload, "to"))}`);
    case "session.status_changed":
      return text(`The Session became ${str(payload, "to") ?? "inactive"}`);
    case "session.ended":
      return text("Ended the Session");
    case "scope.added":
      return text(`Declared Scope ${str(payload, "pattern") ?? ""}`.trimEnd());
    case "scope.removed":
      return text(`Removed declared Scope ${str(payload, "pattern") ?? ""}`.trimEnd());
    case "scope.touched": {
      const paths = strings(payload, "paths");
      const listed = paths.slice(0, MAX_LISTED_PATHS).join(", ");
      return text(
        paths.length === 0
          ? "Touched paths"
          : `Touched ${paths.length} ${paths.length === 1 ? "path" : "paths"}: ${listed}`,
      );
    }
    case "scope.collection_finalized": {
      const count = num(payload, "pathCount");
      return text(
        `Finished collecting touched paths${count === null ? "" : ` (${count} ${count === 1 ? "path" : "paths"})`}`,
      );
    }
    case "scope.coverage_lost": {
      const reason = str(payload, "reason");
      return text(
        `Touched-path coverage became incomplete${reason ? ` (${reason.replaceAll("_", " ")})` : ""}`,
      );
    }
    case "adr.reserved":
      return text(`Reserved ${adrKey(num(payload, "number"))}${quoted(str(payload, "title"))}`);
    case "adr.synced": {
      const commit = str(payload, "commitSha");
      const counts = (["added", "updated", "removed"] as const)
        .map((key) => {
          const count = num(payload, key);
          return count === null ? null : `${count} ${key}`;
        })
        .filter((part) => part !== null);
      return text(
        `Synced ADRs${commit ? ` at ${commit.slice(0, 7)}` : ""}${counts.length > 0 ? `: ${counts.join(", ")}` : ""}${payload.forced === true ? " (forced)" : ""}`,
      );
    }
    case "backlog.pickup":
      return text(payload.noWork ? "No backlog step available" : "Picked up a backlog step");
    case "backlog.changed":
      return text(`Updated backlog (${str(payload, "op")} ${str(payload, "key")})`);
    case "scratchpad.created":
      return text(
        `Created scratchpad ${str(payload, "key") ?? ""}${quoted(str(payload, "title"))}`,
      );
    case "scratchpad.updated": {
      const fields = strings(payload, "fields");
      return text(
        `Edited scratchpad ${str(payload, "key") ?? ""}${fields.length > 0 ? ` (${fields.join(", ")})` : ""}`,
      );
    }
    case "scratchpad.pin_changed": {
      const to = num(payload, "to");
      const key = str(payload, "key") ?? "";
      return text(to === null ? `Unpinned scratchpad ${key}` : `Pinned scratchpad ${key} at ${to}`);
    }
    case "scratchpad.archived":
      return text(`Archived scratchpad ${str(payload, "key") ?? ""}`.trimEnd());
    case "scratchpad.note_appended":
      return text(`Added a note to scratchpad ${str(payload, "key") ?? ""}`.trimEnd());
    case UNAVAILABLE_EVENT_TYPE:
      return text("Event details unavailable");
    default:
      return text(`Event ${type}`);
  }
}

function adrKey(number: number | null): string {
  return number !== null &&
    Number.isInteger(number) &&
    number >= MIN_ADR_NUMBER &&
    number <= MAX_ADR_NUMBER
    ? formatAdrNumber(number)
    : "an ADR";
}

function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}
