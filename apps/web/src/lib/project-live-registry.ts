import { compareFeedPositions, decodeFeedCursor } from "@hivemind/contract";
import {
  type LiveUpdateScope,
  liveUpdateScopeKey,
  shouldRefreshFor,
} from "./project-event-filters";
import type {
  ProjectEventStream,
  ProjectEventStreamSnapshot,
  StreamEvent,
} from "./project-event-stream";

export interface LivePage {
  projectId: string;
  cursor: string;
  scope: LiveUpdateScope;
  asOf?: number;
}

export interface LiveStreamRequest {
  projectId: string;
  initialCursor: string;
  lastSyncAt: number | null;
  canRefresh: () => boolean;
  shouldRefresh: (event: StreamEvent) => boolean;
}

export interface ProjectLiveRegistry {
  register(id: string, page: LivePage): void;
  unregister(id: string): void;
  isPaused(): boolean;
  setPaused(paused: boolean): void;
  attach(): void;
  detach(): void;
  navigated(pathname: string): void;
  getSnapshot(): ProjectEventStreamSnapshot | null;
  subscribe(listener: () => void): () => void;
}

export function streamIsPastFence(
  streamCursor: string,
  pageCursor: string,
  projectId: string,
): boolean {
  const stream = decodeFeedCursor(streamCursor, projectId);
  const page = decodeFeedCursor(pageCursor, projectId);
  if (!stream.ok || !page.ok) return true;
  return compareFeedPositions(stream.position, page.position) > 0;
}

interface LostAccess {
  pathname: string;
  snapshot: ProjectEventStreamSnapshot;
  checking: boolean;
}

export function createProjectLiveRegistry(options: {
  createStream: (request: LiveStreamRequest) => ProjectEventStream;
}): ProjectLiveRegistry {
  const pages = new Map<string, LivePage>();
  const listeners = new Set<() => void>();
  let attached = false;
  let paused = false;

  let stream: ProjectEventStream | null = null;
  let stopListening: (() => void) | null = null;
  let streamProjectId: string | null = null;
  let streamStartCursor: string | null = null;
  let filterScope: LiveUpdateScope | null = null;
  let filterKey: string | null = null;

  let pathname: string | null = null;
  let lost: LostAccess | null = null;
  let restored = false;
  let lastPage: LivePage | null = null;
  let revealed = false;

  const notify = () => {
    for (const listener of listeners) listener();
  };

  const activePage = (): LivePage | null => {
    let last: LivePage | null = null;
    for (const page of pages.values()) last = page;
    return last;
  };

  const closeStream = () => {
    if (!stream) return;
    stopListening?.();
    stopListening = null;
    stream.close();
    stream = null;
    streamProjectId = null;
    streamStartCursor = null;
    filterScope = null;
    filterKey = null;
    notify();
  };

  const onStreamChange = () => {
    const snapshot = stream?.getSnapshot();
    const kind = snapshot?.status.kind;
    if (snapshot && kind === "access-lost" && (lost === null || lost.checking)) {
      lost = { pathname: pathname ?? "", snapshot, checking: false };
    } else if (lost?.checking && kind === "live") {
      lost = null;
      revealed = true;
    }
    notify();
  };

  const startStream = (page: LivePage) => {
    filterScope = page.scope;
    filterKey = liveUpdateScopeKey(page.scope);
    streamProjectId = page.projectId;
    streamStartCursor = page.cursor;
    const reconcile = (restored || revealed) && lost === null;
    restored = false;
    revealed = false;
    const created = options.createStream({
      projectId: page.projectId,
      initialCursor: page.cursor,
      lastSyncAt: page.asOf ?? null,
      canRefresh: () => !paused,
      shouldRefresh: (event) => (filterScope ? shouldRefreshFor(filterScope, event) : true),
    });
    stream = created;
    stopListening = created.subscribe(onStreamChange);
    created.start();
    if (reconcile) created.invalidate();
    notify();
  };

  const sync = () => {
    if (!attached) return;
    const shown = activePage();
    if (shown) lastPage = shown;
    const page = shown ?? (lost?.checking ? lastPage : null);
    if (!page) return;
    if (lost && !lost.checking) return;
    if (stream && streamProjectId !== page.projectId) closeStream();
    if (stream) {
      const status = stream.getSnapshot().status.kind;
      if (status === "access-lost") return;
      if (status === "error" || status === "closed") {
        if (page.cursor === streamStartCursor) return;
        closeStream();
      }
    }
    if (!stream) {
      startStream(page);
      return;
    }
    if (stream.adoptFence(page.cursor)) streamStartCursor = page.cursor;
    const key = liveUpdateScopeKey(page.scope);
    filterScope = page.scope;
    if (revealed && shown) {
      revealed = false;
      filterKey = key;
      stream.invalidate();
      return;
    }
    if (key === filterKey) return;
    filterKey = key;
    if (streamIsPastFence(stream.getSnapshot().cursor, page.cursor, page.projectId)) {
      stream.invalidate();
    }
  };

  return {
    register(id, page) {
      pages.set(id, page);
      sync();
    },
    unregister(id) {
      if (pages.delete(id)) sync();
    },
    isPaused: () => paused,
    setPaused(next) {
      if (paused === next) return;
      paused = next;
      if (!paused && !lost) stream?.invalidate();
      notify();
    },
    attach() {
      if (attached) return;
      attached = true;
      sync();
    },
    detach() {
      if (attached) restored = true;
      attached = false;
      closeStream();
    },
    navigated(next) {
      pathname = next;
      if (lost !== null && !lost.checking && next !== lost.pathname) {
        lost = { ...lost, checking: true };
        closeStream();
        sync();
      }
    },
    getSnapshot: () => lost?.snapshot ?? stream?.getSnapshot() ?? null,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
