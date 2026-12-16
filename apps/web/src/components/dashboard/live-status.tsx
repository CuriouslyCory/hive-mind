"use client";

import { type ReactNode, useContext, useSyncExternalStore } from "react";
import { Button } from "../../design-system/button";
import type { ProjectEventStreamSnapshot } from "../../lib/project-event-stream";
import type { ProjectLiveRegistry } from "../../lib/project-live-registry";
import { LiveRegistryContext, useProjectLiveSnapshot } from "./project-live-updates";

export type LiveStatusState =
  | "paused"
  | "idle"
  | "connecting"
  | "live"
  | "delayed"
  | "reconnecting"
  | "offline"
  | "stopped"
  | "access-lost";

export function liveStatusState(snapshot: ProjectEventStreamSnapshot | null): LiveStatusState {
  if (snapshot === null) return "idle";
  switch (snapshot.status.kind) {
    case "connecting":
      return "connecting";
    case "live":
      return snapshot.withheld ? "delayed" : "live";
    case "reconnecting":
      return "reconnecting";
    case "offline":
      return "offline";
    case "access-lost":
      return "access-lost";
    default:
      return "stopped";
  }
}

function SyncedAt({ at }: { at: number }) {
  const date = new Date(at);
  return <time dateTime={date.toISOString()}>{date.toLocaleTimeString()}</time>;
}

export function LiveStatus() {
  const registry = useContext(LiveRegistryContext);
  const snapshot = useProjectLiveSnapshot();
  if (!registry) return null;
  return <LiveStatusControl registry={registry} snapshot={snapshot} />;
}

function LiveStatusControl({
  registry,
  snapshot,
}: {
  registry: ProjectLiveRegistry;
  snapshot: ProjectEventStreamSnapshot | null;
}) {
  const paused = useSyncExternalStore(registry.subscribe, registry.isPaused, () => false);
  return <LiveStatusView snapshot={snapshot} paused={paused} onPauseChange={registry.setPaused} />;
}

export function LiveStatusView({
  snapshot,
  paused,
  onPauseChange,
}: {
  snapshot: ProjectEventStreamSnapshot | null;
  paused?: boolean;
  onPauseChange?: (paused: boolean) => void;
}) {
  const connection = liveStatusState(snapshot);
  const canPause =
    connection !== "idle" && connection !== "stopped" && connection !== "access-lost";
  const state = paused && canPause ? "paused" : connection;
  const lastSyncAt = snapshot?.lastSyncAt ?? null;

  let words: ReactNode = null;
  let showsSyncedAt = false;
  switch (state) {
    case "paused":
      words = "Updates paused.";
      showsSyncedAt = true;
      break;
    case "idle":
      break;
    case "connecting":
      words = "Connecting to live updates…";
      break;
    case "live":
      words = "Live";
      break;
    case "delayed":
      words = "Live, but updates are delayed by a long-running change.";
      showsSyncedAt = true;
      break;
    case "reconnecting":
      words = "Reconnecting.";
      showsSyncedAt = true;
      break;
    case "offline":
      words = "Offline.";
      showsSyncedAt = true;
      break;
    case "stopped":
      words = "Live updates stopped. Reload the page to resume.";
      showsSyncedAt = true;
      break;
    case "access-lost":
      words = "Access to this Project ended.";
      break;
  }

  return (
    <div className="live-status" data-state={state} data-testid="live-status">
      <output aria-live="polite">{words}</output>
      {state === "live" && snapshot?.refreshing && <span aria-hidden="true">. Updating…</span>}
      {showsSyncedAt && lastSyncAt !== null && (
        <span data-testid="live-status-synced-at">
          {state === "delayed" ? " Updated at " : " Showing data from "}
          <SyncedAt at={lastSyncAt} />.
        </span>
      )}
      {canPause && onPauseChange && (
        <>
          {" "}
          <Button size="sm" onClick={() => onPauseChange(!paused)}>
            {paused ? "Resume updates" : "Pause updates"}
          </Button>
        </>
      )}
    </div>
  );
}
