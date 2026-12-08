import {
  EVENT_STREAM_BATCH_MAX_BYTES,
  EVENT_STREAM_BATCH_MAX_EVENTS,
  EVENT_STREAM_HEARTBEAT_INTERVAL_MS,
  EVENT_STREAM_MAX_BUFFERED_BYTES,
  EVENT_STREAM_POLL_INTERVAL_MS,
  EVENT_STREAM_ROTATE_AFTER_MS,
  type EventStreamFrame,
  encodeFeedCursor,
  type FeedPosition,
  MAX_EVENT_STREAM_FRAME_BYTES,
} from "@hivemind/contract";
import {
  type Db,
  type DbOrTransaction,
  describeFailure,
  type FeedBatch,
  feedPositionOf,
  isIssuableFeedPosition,
  pollEventFeed,
  readFeedHorizon,
} from "@hivemind/db";
import { withEventMeta } from "@orpc/server";
import { sql } from "drizzle-orm";
import { toEventDto } from "../api/coordination-dto";

export interface EventStreamSettings {
  pollIntervalMs: number;
  heartbeatIntervalMs: number;
  rotateAfterMs: number;
  statementTimeoutMs: number;
  stepTimeoutMs: number;
  slowConsumerTimeoutMs: number;
  withheldLogAfterMs: number;
  batchMaxEvents: number;
  batchMaxBytes: number;
  maxBufferedBytes: number;
  frameMaxBytes: number;
}

export const DEFAULT_EVENT_STREAM_SETTINGS: Readonly<EventStreamSettings> = Object.freeze({
  pollIntervalMs: EVENT_STREAM_POLL_INTERVAL_MS,
  heartbeatIntervalMs: EVENT_STREAM_HEARTBEAT_INTERVAL_MS,
  rotateAfterMs: EVENT_STREAM_ROTATE_AFTER_MS,
  statementTimeoutMs: 5000,
  stepTimeoutMs: 8000,
  slowConsumerTimeoutMs: 5000,
  withheldLogAfterMs: 30_000,
  batchMaxEvents: EVENT_STREAM_BATCH_MAX_EVENTS,
  batchMaxBytes: EVENT_STREAM_BATCH_MAX_BYTES,
  maxBufferedBytes: EVENT_STREAM_MAX_BUFFERED_BYTES,
  frameMaxBytes: MAX_EVENT_STREAM_FRAME_BYTES,
});

export function uncountedFrameBytes(settings: Readonly<EventStreamSettings>): number {
  return 3 * settings.frameMaxBytes;
}

export function queueHighWaterMark(settings: Readonly<EventStreamSettings>): number {
  return Math.max(
    1,
    settings.maxBufferedBytes - settings.batchMaxBytes - uncountedFrameBytes(settings),
  );
}

export type StreamEndReason = "rotate" | "done" | "abort" | "cancel" | "slow_consumer" | "failed";

export class StreamEndedError extends Error {
  constructor() {
    super("The Event stream ended.");
    this.name = "StreamEndedError";
  }
}

export class StreamLifecycle {
  readonly settings: Readonly<EventStreamSettings>;
  readonly signal: AbortSignal;
  private readonly controller = new AbortController();
  private readonly deadline: ReturnType<typeof setTimeout>;
  private stall: ReturnType<typeof setTimeout> | undefined;
  private readonly onRequestAbort = () => this.end("abort");
  private readonly requestSignal: AbortSignal | undefined;
  private readonly endListeners: ((reason: StreamEndReason) => void)[] = [];
  private queued: () => number = () => 0;
  private endReason: StreamEndReason | undefined;

  constructor(options: { settings?: Partial<EventStreamSettings>; requestSignal?: AbortSignal }) {
    this.settings = { ...DEFAULT_EVENT_STREAM_SETTINGS, ...options.settings };
    this.signal = this.controller.signal;
    this.deadline = setTimeout(() => this.end("rotate"), this.settings.rotateAfterMs);
    this.requestSignal = options.requestSignal;
    if (this.requestSignal?.aborted) this.end("abort");
    else this.requestSignal?.addEventListener("abort", this.onRequestAbort, { once: true });
  }

  get reason(): StreamEndReason | undefined {
    return this.endReason;
  }

  queuedBytes(): number {
    return this.queued();
  }

  end(reason: StreamEndReason): void {
    if (this.endReason !== undefined) return;
    this.endReason = reason;
    clearTimeout(this.deadline);
    clearTimeout(this.stall);
    this.requestSignal?.removeEventListener("abort", this.onRequestAbort);
    this.controller.abort(reason);
    for (const listener of this.endListeners.splice(0)) listener(reason);
  }

  sleep(ms: number): Promise<boolean> {
    if (this.signal.aborted) return Promise.resolve(false);
    return new Promise((resolve) => {
      const onEnd = () => {
        clearTimeout(timer);
        resolve(false);
      };
      const timer = setTimeout(() => {
        this.signal.removeEventListener("abort", onEnd);
        resolve(true);
      }, ms);
      this.signal.addEventListener("abort", onEnd, { once: true });
    });
  }

  run<T>(work: () => Promise<T>, timeoutMs: number): Promise<T> {
    if (this.signal.aborted) return Promise.reject(new StreamEndedError());
    return new Promise<T>((resolve, reject) => {
      let settled = false;
      const settle = (finish: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.signal.removeEventListener("abort", onEnd);
        finish();
      };
      const onEnd = () => settle(() => reject(new StreamEndedError()));
      const timer = setTimeout(
        () => settle(() => reject(new Error(`A stream step took longer than ${timeoutMs} ms.`))),
        timeoutMs,
      );
      this.signal.addEventListener("abort", onEnd, { once: true });
      work().then(
        (value) => settle(() => resolve(value)),
        (error: unknown) => settle(() => reject(error)),
      );
    });
  }

  transaction<T>(db: Db, fn: (tx: DbOrTransaction) => Promise<T>): Promise<T> {
    const { statementTimeoutMs, stepTimeoutMs } = this.settings;
    return this.run(
      () =>
        db.transaction(async (tx) => {
          if (this.signal.aborted) throw new StreamEndedError();
          await tx.execute(
            sql`select set_config('statement_timeout', ${String(statementTimeoutMs)}, true)`,
          );
          return fn(tx);
        }),
      stepTimeoutMs,
    );
  }

  wrap(body: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
    const reader = body.getReader();
    const highWaterMark = queueHighWaterMark(this.settings);
    return new ReadableStream<Uint8Array>(
      {
        start: (controller) => {
          this.queued = () =>
            Math.max(0, highWaterMark - (controller.desiredSize ?? highWaterMark));
          const settle = (reason: StreamEndReason) => {
            reader.cancel(reason).catch(() => {});
            try {
              if (reason === "rotate" || reason === "done") controller.close();
              else
                controller.error(new DOMException(`Event stream ended: ${reason}.`, "AbortError"));
            } catch {}
          };
          if (this.endReason !== undefined) settle(this.endReason);
          else this.endListeners.push(settle);
        },
        pull: async (controller) => {
          clearTimeout(this.stall);
          let chunk: ReadableStreamReadResult<Uint8Array>;
          try {
            chunk = await reader.read();
          } catch {
            this.end("failed");
            return;
          }
          if (this.endReason !== undefined) return;
          if (chunk.done) {
            this.end("done");
            return;
          }
          controller.enqueue(chunk.value);
          if ((controller.desiredSize ?? 1) <= 0) {
            this.stall = setTimeout(
              () => this.end("slow_consumer"),
              this.settings.slowConsumerTimeoutMs,
            );
          }
        },
        cancel: () => this.end("cancel"),
      },
      { highWaterMark, size: (chunk) => chunk.byteLength },
    );
  }
}

export type StreamAccess = { ok: true } | { ok: false; code: "UNAUTHORIZED" | "NOT_FOUND" };

export interface OpenEventStreamOptions {
  db: Db;
  projectId: string;
  start: FeedPosition | null;
  authorize: (executor: DbOrTransaction) => Promise<StreamAccess>;
  lifecycle: StreamLifecycle;
}

export async function openEventStream(
  options: OpenEventStreamOptions,
): Promise<AsyncGenerator<EventStreamFrame, void, undefined> | null> {
  const { db, lifecycle } = options;
  let start: FeedPosition;
  if (options.start) {
    const position = options.start;
    const issuable = await lifecycle.transaction(db, (tx) => isIssuableFeedPosition(tx, position));
    if (!issuable) return null;
    start = position;
  } else {
    start = { xid: await lifecycle.transaction(db, readFeedHorizon), seq: "0" };
  }
  return streamFrames({ ...options, start });
}

async function* streamFrames(
  options: OpenEventStreamOptions & { start: FeedPosition },
): AsyncGenerator<EventStreamFrame, void, undefined> {
  const { db, projectId, authorize, lifecycle } = options;
  const { settings, signal } = lifecycle;
  const cursor = (position: FeedPosition) => encodeFeedCursor({ projectId, ...position });
  const withheld = new WithheldDiagnostics(projectId, settings.withheldLogAfterMs);
  let position = options.start;
  let nextHeartbeat = Date.now() + settings.heartbeatIntervalMs;

  try {
    yield withEventMeta({ type: "ready" as const }, { id: cursor(position) });
    while (!signal.aborted) {
      let full = false;
      const free =
        settings.maxBufferedBytes - uncountedFrameBytes(settings) - lifecycle.queuedBytes();
      if (free >= settings.batchMaxBytes) {
        const step = await lifecycle.transaction(db, async (tx) => {
          const access = await authorize(tx);
          if (!access.ok) return access;
          const batch = await pollEventFeed(tx, {
            projectId,
            after: position,
            limit: settings.batchMaxEvents,
            maxBytes: settings.batchMaxBytes,
          });
          return { ok: true as const, batch };
        });
        if (!step.ok) {
          yield { type: "access_lost", code: step.code };
          return;
        }
        const { batch } = step;
        withheld.observe(batch);
        full = batch.events.length >= settings.batchMaxEvents || batch.truncated;
        for (let row = batch.events.shift(); row !== undefined; row = batch.events.shift()) {
          if (signal.aborted) return;
          const next = feedPositionOf(row);
          yield withEventMeta(
            { type: "event" as const, event: toEventDto(row) },
            { id: cursor(next) },
          );
          position = next;
        }
      }
      if (signal.aborted) return;
      if (Date.now() >= nextHeartbeat) {
        nextHeartbeat = Date.now() + settings.heartbeatIntervalMs;
        yield {
          type: "heartbeat",
          serverTime: new Date().toISOString(),
          withheld: withheld.current,
        };
      }
      if (!full && !(await lifecycle.sleep(settings.pollIntervalMs))) return;
    }
  } catch (error) {
    if (error instanceof StreamEndedError || signal.aborted) return;
    console.error(
      `Event stream for Project ${projectId} failed after it opened: ${describeFailure(error)}`,
    );
    throw error;
  }
}

class WithheldDiagnostics {
  current = false;
  private since: number | undefined;
  private reported = false;

  constructor(
    private readonly projectId: string,
    private readonly logAfterMs: number,
  ) {}

  observe(batch: FeedBatch): void {
    this.current = batch.withheld;
    if (!batch.withheld) {
      this.since = undefined;
      return;
    }
    const now = Date.now();
    this.since ??= now;
    if (!this.reported && now - this.since >= this.logAfterMs) {
      this.reported = true;
      console.warn(
        `Event stream for Project ${this.projectId}: newer Events have been withheld for ` +
          `${Math.round((now - this.since) / 1000)} s behind feed horizon ${batch.horizon}; ` +
          "a transaction older than the horizon is still open (ADR-0010).",
      );
    }
  }
}
