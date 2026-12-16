import {
  compareFeedPositions,
  decodeFeedCursor,
  eventStreamReconnectDelay,
  type FeedPosition,
  MAX_EVENT_STREAM_FRAME_BYTES,
} from "@hivemind/contract";
import { decodeEventMessage, type EventMessage } from "@orpc/standard-server";

export const MAX_SSE_MESSAGE_BYTES = MAX_EVENT_STREAM_FRAME_BYTES;

export class SseMessageTooLargeError extends Error {
  constructor() {
    super(`An event stream message exceeded ${MAX_SSE_MESSAGE_BYTES} bytes.`);
    this.name = "SseMessageTooLargeError";
  }
}

function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      index++;
    } else bytes += 3;
  }
  return bytes;
}

const MESSAGE_DELIMITER = /(?:\r\n|\r(?!\n)|\n){2}/;
const MESSAGE_DELIMITER_GLOBAL = /(?:\r\n|\r(?!\n)|\n){2}/g;

export class BoundedSseDecoder {
  readonly #text = new TextDecoder("utf-8");
  readonly #maxBytes: number;
  #pending: string[] = [];
  #pendingBytes = 0;
  #tail = "";
  #discardLeadingLF = false;

  constructor(maxMessageBytes: number = MAX_SSE_MESSAGE_BYTES) {
    this.#maxBytes = maxMessageBytes;
  }

  push(bytes: Uint8Array): EventMessage[] {
    const messages: EventMessage[] = [];
    for (let start = 0; start < bytes.length; start += this.#maxBytes) {
      const slice = bytes.subarray(start, start + this.#maxBytes);
      this.#feed(this.#text.decode(slice, { stream: true }), messages);
    }
    return messages;
  }

  end(): boolean {
    const rest = this.#text.decode();
    if (rest !== "") this.#feed(rest, []);
    return this.#pending.length === 0;
  }

  #feed(input: string, messages: EventMessage[]): void {
    let chunk = input;
    if (chunk === "") return;
    if (this.#discardLeadingLF) {
      this.#discardLeadingLF = false;
      if (chunk.charCodeAt(0) === 10) chunk = chunk.slice(1);
      if (chunk === "") return;
    }
    const scan = this.#tail + chunk;
    if (!MESSAGE_DELIMITER.test(scan)) {
      const bytes = this.#pendingBytes + utf8ByteLength(chunk);
      if (bytes > this.#maxBytes) throw new SseMessageTooLargeError();
      this.#pending.push(chunk);
      this.#pendingBytes = bytes;
      this.#tail = scan.slice(-3);
      return;
    }
    this.#pending.push(chunk);
    const buffered = this.#pending.join("");
    const offset = buffered.length - scan.length;
    const parts: string[] = [];
    let start = 0;
    for (const match of scan.matchAll(MESSAGE_DELIMITER_GLOBAL)) {
      const part = buffered.slice(start, offset + match.index);
      if (utf8ByteLength(part) > this.#maxBytes) throw new SseMessageTooLargeError();
      parts.push(part);
      start = offset + match.index + match[0].length;
    }
    const incomplete = buffered.slice(start);
    const incompleteBytes = utf8ByteLength(incomplete);
    if (incompleteBytes > this.#maxBytes) throw new SseMessageTooLargeError();
    this.#pending = incomplete === "" ? [] : [incomplete];
    this.#pendingBytes = incompleteBytes;
    this.#tail = incomplete.slice(-3);
    if (incomplete === "") this.#discardLeadingLF = chunk.charCodeAt(chunk.length - 1) === 13;
    for (const part of parts) messages.push(decodeEventMessage(part));
  }
}

export interface StreamEvent {
  id: string;
  type: string;
  projectId: string;
  seq: string;
  writerXid: string;
  actorSessionId: string | null;
  planId: string | null;
  taskId: string | null;
  sessionId: string | null;
  payload: unknown;
}

export type AccessLostCode = "UNAUTHORIZED" | "FORBIDDEN" | "NOT_FOUND";

export type StreamFrame =
  | { kind: "event"; event: StreamEvent; cursor: string; position: FeedPosition }
  | { kind: "ready"; cursor: string | null; position: FeedPosition | null }
  | { kind: "heartbeat"; withheld: boolean }
  | { kind: "access-lost"; code: AccessLostCode }
  | { kind: "end" }
  | { kind: "server-error"; status: number | null; code: string | null }
  | { kind: "ignored" }
  | { kind: "malformed"; reason: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DECIMAL = /^(?:0|[1-9][0-9]{0,19})$/;
const EVENT_TYPE = /^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)*$/;
const MAX_EVENT_TYPE_LENGTH = 128;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

function isNullableUuid(value: unknown): value is string | null {
  return value === null || isUuid(value);
}

function readStreamEvent(value: unknown): StreamEvent | null {
  if (!isRecord(value)) return null;
  const { id, type, projectId, seq, writerXid, actorSessionId, planId, taskId, sessionId } = value;
  if (!isUuid(id) || !isUuid(projectId)) return null;
  if (typeof type !== "string" || type.length > MAX_EVENT_TYPE_LENGTH || !EVENT_TYPE.test(type)) {
    return null;
  }
  if (typeof seq !== "string" || !DECIMAL.test(seq)) return null;
  if (typeof writerXid !== "string" || !DECIMAL.test(writerXid)) return null;
  if (
    !isNullableUuid(actorSessionId) ||
    !isNullableUuid(planId) ||
    !isNullableUuid(taskId) ||
    !isNullableUuid(sessionId)
  ) {
    return null;
  }
  return {
    id,
    type,
    projectId,
    seq,
    writerXid,
    actorSessionId,
    planId,
    taskId,
    sessionId,
    payload: value.payload,
  };
}

function parseJson(data: string | undefined): unknown {
  if (data === undefined) return undefined;
  try {
    return JSON.parse(data);
  } catch {
    return undefined;
  }
}

function unwrapFrame(value: unknown): unknown {
  if (isRecord(value) && !("type" in value) && "json" in value) return value.json;
  return value;
}

function readAccessLostCode(value: unknown): AccessLostCode {
  return value === "NOT_FOUND" || value === "FORBIDDEN" ? value : "UNAUTHORIZED";
}

function accessLostCodeForStatus(status: number | null): AccessLostCode | null {
  if (status === 401) return "UNAUTHORIZED";
  if (status === 403) return "FORBIDDEN";
  if (status === 404) return "NOT_FOUND";
  return null;
}

export function interpretSseMessage(message: EventMessage, projectId: string): StreamFrame {
  if (message.data === undefined) return { kind: "ignored" };
  if (utf8ByteLength(message.data) > MAX_EVENT_STREAM_FRAME_BYTES) {
    return { kind: "malformed", reason: "frame too large" };
  }
  const name = message.event ?? "message";
  const value = unwrapFrame(parseJson(message.data));

  if (name === "error") {
    const status = isRecord(value) && typeof value.status === "number" ? value.status : null;
    const code = isRecord(value) && typeof value.code === "string" ? value.code : null;
    return { kind: "server-error", status, code };
  }
  if (name === "done") {
    if (isRecord(value) && value.type === "access_lost") {
      return { kind: "access-lost", code: readAccessLostCode(value.code) };
    }
    return { kind: "end" };
  }
  if (name !== "message") return { kind: "ignored" };
  if (!isRecord(value) || typeof value.type !== "string") {
    return { kind: "malformed", reason: "frame is not an object with a type" };
  }

  switch (value.type) {
    case "event": {
      const event = readStreamEvent(value.event);
      if (!event) return { kind: "malformed", reason: "invalid Event" };
      if (event.projectId !== projectId.toLowerCase()) {
        return { kind: "malformed", reason: "Event of another Project" };
      }
      if (message.id === undefined) return { kind: "malformed", reason: "Event without an id" };
      const decoded = decodeFeedCursor(message.id, projectId);
      if (!decoded.ok) return { kind: "malformed", reason: `Event id ${decoded.failure}` };
      if (decoded.position.xid !== event.writerXid || decoded.position.seq !== event.seq) {
        return { kind: "malformed", reason: "Event id is not the Event's position" };
      }
      return { kind: "event", event, cursor: message.id, position: decoded.position };
    }
    case "ready": {
      if (message.id === undefined) return { kind: "ready", cursor: null, position: null };
      const decoded = decodeFeedCursor(message.id, projectId);
      if (!decoded.ok) return { kind: "malformed", reason: `ready id ${decoded.failure}` };
      return { kind: "ready", cursor: message.id, position: decoded.position };
    }
    case "heartbeat":
      if (typeof value.withheld !== "boolean") {
        return { kind: "malformed", reason: "heartbeat without withheld" };
      }
      return { kind: "heartbeat", withheld: value.withheld };
    case "access_lost":
      return { kind: "access-lost", code: readAccessLostCode(value.code) };
    default:
      return { kind: "ignored" };
  }
}

export interface RefreshScheduler {
  request(): void;
  stop(): void;
  readonly refreshing: boolean;
}

export function createRefreshScheduler(options: {
  refresh: () => void | Promise<void>;
  canRun?: () => boolean;
  onStart?: () => void;
  onSettled?: (succeeded: boolean) => void;
}): RefreshScheduler {
  let requested = 0;
  let covered = 0;
  let inFlight = false;
  let stopped = false;

  const pump = () => {
    if (stopped || inFlight || covered >= requested) return;
    if (options.canRun && !options.canRun()) return;
    const generation = requested;
    inFlight = true;
    options.onStart?.();
    let succeeded = false;
    void (async () => {
      try {
        await options.refresh();
        succeeded = true;
      } catch {
      } finally {
        covered = generation;
        inFlight = false;
        options.onSettled?.(succeeded);
        pump();
      }
    })();
  };

  return {
    request() {
      if (stopped) return;
      requested++;
      pump();
    },
    stop() {
      stopped = true;
    },
    get refreshing() {
      return inFlight;
    },
  };
}

export type ProjectEventStreamStatus =
  | { kind: "connecting" }
  | { kind: "live" }
  | { kind: "reconnecting"; attempt: number; nextAttemptAt: number | null }
  | { kind: "offline" }
  | { kind: "access-lost"; code: AccessLostCode }
  | { kind: "error"; reason: "bad-request" | "invalid-cursor" }
  | { kind: "closed" };

export interface ProjectEventStreamSnapshot {
  status: ProjectEventStreamStatus;
  cursor: string;
  lastEventAt: number | null;
  lastSyncAt: number | null;
  withheld: boolean;
  refreshing: boolean;
}

export interface VisibilitySource {
  readonly visibilityState: DocumentVisibilityState;
  addEventListener(type: "visibilitychange", listener: () => void): void;
  removeEventListener(type: "visibilitychange", listener: () => void): void;
}

export interface NetworkSource {
  readonly navigator?: { readonly onLine: boolean };
  addEventListener(type: "online" | "offline", listener: () => void): void;
  removeEventListener(type: "online" | "offline", listener: () => void): void;
}

export interface ProjectEventStreamOptions {
  projectId: string;
  initialCursor: string;
  lastSyncAt?: number | null;
  refresh: () => void | Promise<void>;
  canRefresh?: () => boolean;
  shouldRefresh?: (event: StreamEvent) => boolean;
  onAccessLost?: (code: AccessLostCode) => void;
  url?: string;
  fetch?: typeof fetch;
  now?: () => number;
  random?: () => number;
  document?: VisibilitySource | null;
  window?: NetworkSource | null;
  periodicRefreshMs?: number;
  dedupeCapacity?: number;
}

export interface ProjectEventStream {
  start(): void;
  reconcile(): void;
  invalidate(): void;
  adoptFence(cursor: string): boolean;
  close(): void;
  getSnapshot(): ProjectEventStreamSnapshot;
  subscribe(listener: () => void): () => void;
}

export const PERIODIC_REFRESH_MS = 60_000;

export const EVENT_DEDUPE_CAPACITY = 2048;

export const HEALTHY_CONNECTION_MS = 5_000;

export function projectEventStreamUrl(projectId: string): string {
  return `/api/dashboard/projects/${encodeURIComponent(projectId)}/events/stream`;
}

type ConnectionOutcome =
  | { kind: "aborted" }
  | { kind: "ended"; clean: boolean }
  | { kind: "failed" }
  | { kind: "access-lost"; code: AccessLostCode }
  | { kind: "bad-request" };

function defaultDocument(): VisibilitySource | null {
  return typeof document === "undefined" ? null : document;
}

function defaultWindow(): NetworkSource | null {
  return typeof window === "undefined" ? null : window;
}

export function createProjectEventStream(options: ProjectEventStreamOptions): ProjectEventStream {
  const projectId = options.projectId;
  const fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
  const now = options.now ?? Date.now;
  const random = options.random ?? Math.random;
  const doc = options.document === undefined ? defaultDocument() : options.document;
  const win = options.window === undefined ? defaultWindow() : options.window;
  const url = options.url ?? projectEventStreamUrl(projectId);
  const periodicMs = options.periodicRefreshMs ?? PERIODIC_REFRESH_MS;
  const dedupeCapacity = options.dedupeCapacity ?? EVENT_DEDUPE_CAPACITY;

  let snapshot: ProjectEventStreamSnapshot = {
    status: { kind: "connecting" },
    cursor: options.initialCursor,
    lastEventAt: null,
    lastSyncAt: options.lastSyncAt ?? null,
    withheld: false,
    refreshing: false,
  };
  let cursorPosition: FeedPosition | null = null;
  const listeners = new Set<() => void>();
  const seenEventIds = new Set<string>();

  let started = false;
  let terminal = false;
  let connection: AbortController | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let periodicTimer: ReturnType<typeof setInterval> | null = null;
  let attempt = 0;
  let delivered = false;
  let reconcileWhenLive = false;
  let resnapshotUsed = false;
  let rejectedCursor: string | null = null;
  let resnapshotRefreshStarted = false;

  const update = (patch: Partial<ProjectEventStreamSnapshot>) => {
    snapshot = { ...snapshot, ...patch };
    for (const listener of listeners) listener();
  };

  const isVisible = () => !doc || doc.visibilityState === "visible";
  const isOnline = () => win?.navigator?.onLine !== false;

  const scheduler = createRefreshScheduler({
    refresh: () => options.refresh(),
    canRun: () => isVisible() && (options.canRefresh?.() ?? true),
    onStart: () => {
      if (rejectedCursor !== null) resnapshotRefreshStarted = true;
      update({ refreshing: true });
    },
    onSettled: (succeeded) => {
      update(succeeded ? { refreshing: false, lastSyncAt: now() } : { refreshing: false });
      if (rejectedCursor !== null && resnapshotRefreshStarted) {
        finish({ kind: "error", reason: "bad-request" });
      }
    },
  });

  const rememberEvent = (id: string): boolean => {
    if (seenEventIds.has(id)) {
      seenEventIds.delete(id);
      seenEventIds.add(id);
      return false;
    }
    seenEventIds.add(id);
    if (seenEventIds.size > dedupeCapacity) {
      const oldest = seenEventIds.values().next().value;
      if (oldest !== undefined) seenEventIds.delete(oldest);
    }
    return true;
  };

  const clearRetry = () => {
    if (retryTimer !== null) clearTimeout(retryTimer);
    retryTimer = null;
  };

  const startPeriodic = () => {
    if (periodicTimer !== null || terminal) return;
    periodicTimer = setInterval(() => {
      if (isVisible() && snapshot.status.kind !== "offline") scheduler.request();
    }, periodicMs);
  };

  const stopPeriodic = () => {
    if (periodicTimer !== null) clearInterval(periodicTimer);
    periodicTimer = null;
  };

  const abortConnection = () => {
    const current = connection;
    connection = null;
    current?.abort();
  };

  const onVisibilityChange = () => {
    if (terminal) return;
    if (isVisible()) {
      startPeriodic();
      reconcile();
    } else {
      stopPeriodic();
    }
  };

  const onOnline = () => {
    if (terminal) return;
    attempt = 0;
    reconcile();
  };

  const onOffline = () => {
    if (terminal) return;
    abortConnection();
    clearRetry();
    reconcileWhenLive = true;
    update({ status: { kind: "offline" } });
  };

  const removeListeners = () => {
    doc?.removeEventListener("visibilitychange", onVisibilityChange);
    win?.removeEventListener("online", onOnline);
    win?.removeEventListener("offline", onOffline);
  };

  const finish = (status: ProjectEventStreamStatus) => {
    terminal = true;
    abortConnection();
    clearRetry();
    stopPeriodic();
    removeListeners();
    scheduler.stop();
    update({ status });
  };

  const scheduleReconnect = (delay: number) => {
    clearRetry();
    if (!isOnline()) {
      reconcileWhenLive = true;
      update({ status: { kind: "offline" } });
      return;
    }
    if (delay <= 0) {
      connect();
      return;
    }
    retryTimer = setTimeout(() => {
      retryTimer = null;
      connect();
    }, delay);
    update({ status: { kind: "reconnecting", attempt, nextAttemptAt: now() + delay } });
  };

  const backoff = () => {
    reconcileWhenLive = true;
    const delay = eventStreamReconnectDelay(attempt, random);
    attempt++;
    scheduleReconnect(delay);
  };

  const markLive = () => {
    delivered = true;
    if (snapshot.status.kind !== "live") update({ status: { kind: "live" } });
    if (reconcileWhenLive) {
      reconcileWhenLive = false;
      scheduler.request();
    }
  };

  const applyFrame = (frame: StreamFrame): ConnectionOutcome | null => {
    switch (frame.kind) {
      case "event": {
        const isNew = rememberEvent(frame.event.id);
        if (isNew) {
          let affects = true;
          try {
            affects = options.shouldRefresh ? options.shouldRefresh(frame.event) : true;
          } catch {
            affects = true;
          }
          if (affects) scheduler.request();
        }
        const advance =
          cursorPosition === null || compareFeedPositions(frame.position, cursorPosition) > 0;
        if (advance) cursorPosition = frame.position;
        if (advance || isNew) {
          update({
            ...(advance ? { cursor: frame.cursor } : {}),
            ...(isNew ? { lastEventAt: now() } : {}),
          });
        }
        markLive();
        return null;
      }
      case "ready":
        if (frame.cursor !== null && frame.position !== null) {
          cursorPosition = frame.position;
          update({ cursor: frame.cursor });
        }
        markLive();
        return null;
      case "heartbeat":
        if (snapshot.withheld !== frame.withheld) update({ withheld: frame.withheld });
        markLive();
        return null;
      case "access-lost":
        return { kind: "access-lost", code: frame.code };
      case "end":
        return { kind: "ended", clean: true };
      case "server-error": {
        const code = accessLostCodeForStatus(frame.status);
        if (code) return { kind: "access-lost", code };
        return frame.status === 400 ? { kind: "bad-request" } : { kind: "failed" };
      }
      case "ignored":
        return null;
      case "malformed":
        return { kind: "failed" };
    }
  };

  const runConnection = async (controller: AbortController): Promise<ConnectionOutcome> => {
    const aborted = () => controller.signal.aborted;
    let response: Response;
    try {
      response = await fetchImpl(url, {
        method: "GET",
        headers: { accept: "text/event-stream", "last-event-id": snapshot.cursor },
        credentials: "same-origin",
        cache: "no-store",
        redirect: "manual",
        signal: controller.signal,
      });
    } catch {
      return aborted() ? { kind: "aborted" } : { kind: "failed" };
    }
    if (aborted()) return { kind: "aborted" };

    const lostCode = accessLostCodeForStatus(response.status);
    if (lostCode) {
      void response.body?.cancel().catch(() => {});
      return { kind: "access-lost", code: lostCode };
    }
    if (response.status === 400) {
      void response.body?.cancel().catch(() => {});
      return { kind: "bad-request" };
    }
    const contentType = response.headers.get("content-type") ?? "";
    if (response.status !== 200 || !response.body || !/^text\/event-stream\b/i.test(contentType)) {
      void response.body?.cancel().catch(() => {});
      return { kind: "failed" };
    }

    const reader = response.body.getReader();
    const decoder = new BoundedSseDecoder();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (aborted()) return { kind: "aborted" };
        if (done) return { kind: "ended", clean: decoder.end() };
        for (const message of decoder.push(value)) {
          const outcome = applyFrame(interpretSseMessage(message, projectId));
          if (aborted()) return { kind: "aborted" };
          if (outcome) return outcome;
        }
      }
    } catch {
      return aborted() ? { kind: "aborted" } : { kind: "failed" };
    } finally {
      void reader.cancel().catch(() => {});
    }
  };

  function connect(): void {
    if (terminal || rejectedCursor !== null) return;
    clearRetry();
    abortConnection();
    const controller = new AbortController();
    connection = controller;
    delivered = false;
    const openedAt = now();
    if (snapshot.status.kind === "reconnecting" || snapshot.status.kind === "offline") {
      update({ status: { kind: "reconnecting", attempt, nextAttemptAt: null } });
    }
    void runConnection(controller).then((outcome) => {
      if (connection !== controller || terminal) return;
      connection = null;
      controller.abort();
      const healthy = delivered && now() - openedAt >= HEALTHY_CONNECTION_MS;
      if (healthy) {
        attempt = 0;
        resnapshotUsed = false;
      }
      switch (outcome.kind) {
        case "aborted":
          return;
        case "access-lost":
          options.onAccessLost?.(outcome.code);
          finish({ kind: "access-lost", code: outcome.code });
          return;
        case "bad-request":
          if (resnapshotUsed) {
            finish({ kind: "error", reason: "bad-request" });
            return;
          }
          resnapshotUsed = true;
          rejectedCursor = snapshot.cursor;
          resnapshotRefreshStarted = false;
          cursorPosition = null;
          update({ status: { kind: "reconnecting", attempt, nextAttemptAt: null } });
          scheduler.request();
          return;
        case "ended":
          if (outcome.clean && healthy) scheduleReconnect(0);
          else backoff();
          return;
        case "failed":
          backoff();
          return;
      }
    });
  }

  function reconcile(): void {
    if (!started || terminal) return;
    scheduler.request();
    if (connection === null && isOnline()) connect();
  }

  return {
    start() {
      if (started || terminal) return;
      started = true;
      const decoded = decodeFeedCursor(options.initialCursor, projectId);
      if (!decoded.ok) {
        finish({ kind: "error", reason: "invalid-cursor" });
        return;
      }
      cursorPosition = decoded.position;
      doc?.addEventListener("visibilitychange", onVisibilityChange);
      win?.addEventListener("online", onOnline);
      win?.addEventListener("offline", onOffline);
      if (isVisible()) startPeriodic();
      if (isOnline()) connect();
      else onOffline();
    },
    reconcile,
    invalidate() {
      if (!started || terminal) return;
      scheduler.request();
    },
    adoptFence(cursor) {
      if (terminal || rejectedCursor === null || !resnapshotRefreshStarted) return false;
      if (cursor === rejectedCursor) return false;
      const decoded = decodeFeedCursor(cursor, projectId);
      if (!decoded.ok) {
        finish({ kind: "error", reason: "invalid-cursor" });
        return false;
      }
      rejectedCursor = null;
      cursorPosition = decoded.position;
      attempt = 0;
      update({ cursor });
      if (isOnline()) connect();
      else onOffline();
      return true;
    },
    close() {
      if (terminal) return;
      finish({ kind: "closed" });
    },
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
