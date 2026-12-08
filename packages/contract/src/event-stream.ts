import { z } from "zod";
import { cursorSchema, idSchema, timestampSchema } from "./common.ts";
import { eventSchema, MAX_EVENT_BYTES } from "./event.ts";

export interface FeedPosition {
  xid: string;
  seq: string;
}

export const MAX_FEED_XID = 2n ** 64n - 1n;

export const MAX_FEED_SEQ = 2n ** 63n - 1n;

export const FEED_ORIGIN: FeedPosition = Object.freeze({ xid: "0", seq: "0" });

export type FeedCursorFailure =
  | "malformed"
  | "unsupported_version"
  | "wrong_project"
  | "out_of_range";

export type FeedCursorResult =
  | { ok: true; position: FeedPosition }
  | { ok: false; failure: FeedCursorFailure };

const FEED_CURSOR_VERSION = "f1";
const SEPARATOR = ".";
const CANONICAL_DECIMAL = /^(?:0|[1-9][0-9]*)$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function canonicalDecimal(value: string | bigint, max: bigint): string | null {
  if (typeof value === "string") {
    if (!CANONICAL_DECIMAL.test(value) || value.length > max.toString().length) return null;
  }
  const number = BigInt(value);
  return number >= 0n && number <= max ? number.toString() : null;
}

function toBase64Url(text: string): string {
  return btoa(text).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function fromBase64Url(text: string): string | null {
  if (text.length % 4 === 1) return null;
  try {
    return atob(text.replaceAll("-", "+").replaceAll("_", "/"));
  } catch {
    return null;
  }
}

export function encodeFeedCursor(input: {
  projectId: string;
  xid: string | bigint;
  seq: string | bigint;
}): string {
  const projectId = input.projectId.toLowerCase();
  const xid = canonicalDecimal(input.xid, MAX_FEED_XID);
  const seq = canonicalDecimal(input.seq, MAX_FEED_SEQ);
  if (!UUID.test(projectId) || xid === null || seq === null) {
    throw new RangeError("A feed cursor needs a Project UUID, an xid8 and a bigint seq.");
  }
  return toBase64Url([FEED_CURSOR_VERSION, projectId, xid, seq].join(SEPARATOR));
}

export function feedOriginCursor(projectId: string): string {
  return encodeFeedCursor({ projectId, ...FEED_ORIGIN });
}

export function decodeFeedCursor(cursor: string, projectId: string): FeedCursorResult {
  const fail = (failure: FeedCursorFailure): FeedCursorResult => ({ ok: false, failure });
  if (!cursorSchema.safeParse(cursor).success) return fail("malformed");
  const text = fromBase64Url(cursor);
  if (text === null || toBase64Url(text) !== cursor) return fail("malformed");
  const parts = text.split(SEPARATOR);
  if (parts.length !== 4) return fail("malformed");
  const [version, boundProject, xidText, seqText] = parts as [string, string, string, string];
  if (!/^f[0-9]+$/.test(version)) return fail("malformed");
  if (version !== FEED_CURSOR_VERSION) return fail("unsupported_version");
  if (!UUID.test(boundProject)) return fail("malformed");
  if (boundProject !== projectId.toLowerCase()) return fail("wrong_project");
  const xid = canonicalDecimal(xidText, MAX_FEED_XID);
  const seq = canonicalDecimal(seqText, MAX_FEED_SEQ);
  if (xid === null || seq === null) return fail("out_of_range");
  return { ok: true, position: { xid, seq } };
}

export function compareFeedPositions(a: FeedPosition, b: FeedPosition): -1 | 0 | 1 {
  const [left, right] =
    a.xid === b.xid ? [BigInt(a.seq), BigInt(b.seq)] : [BigInt(a.xid), BigInt(b.xid)];
  return left === right ? 0 : left < right ? -1 : 1;
}

export function isFeedFence(position: FeedPosition): boolean {
  return position.seq === "0";
}

export const EVENT_STREAM_POLL_INTERVAL_MS = 1000;

export const EVENT_STREAM_BATCH_MAX_EVENTS = 100;

export const MAX_EVENT_STREAM_FRAME_BYTES = MAX_EVENT_BYTES + 1024;

export const EVENT_STREAM_MAX_BUFFERED_BYTES = 1024 * 1024;

export const EVENT_STREAM_BATCH_MAX_BYTES = EVENT_STREAM_MAX_BUFFERED_BYTES / 2;

export const EVENT_STREAM_BATCH_MIN_EVENTS = Math.floor(
  EVENT_STREAM_BATCH_MAX_BYTES / MAX_EVENT_STREAM_FRAME_BYTES,
);

export const EVENT_STREAM_HEARTBEAT_INTERVAL_MS = 15_000;

export const EVENT_STREAM_ROTATE_AFTER_MS = 50_000;

export const EVENT_STREAM_MAX_DURATION_SECONDS = 60;

export const EVENT_STREAM_RECONNECT_MIN_MS = 1000;

export const EVENT_STREAM_RECONNECT_MAX_MS = 30_000;

export function eventStreamReconnectDelay(
  attempt: number,
  random: () => number = Math.random,
): number {
  const exponent = Math.min(16, Math.max(0, Math.floor(attempt) || 0));
  const ceiling = Math.min(
    EVENT_STREAM_RECONNECT_MAX_MS,
    EVENT_STREAM_RECONNECT_MIN_MS * 2 ** exponent,
  );
  const jittered = ceiling * (0.5 + 0.5 * Math.min(Math.max(random(), 0), 1));
  return Math.round(Math.max(EVENT_STREAM_RECONNECT_MIN_MS, jittered));
}

export const eventFrameSchema = z.strictObject({
  type: z.literal("event"),
  event: eventSchema,
});

export const readyFrameSchema = z.strictObject({
  type: z.literal("ready"),
});

export const heartbeatFrameSchema = z.strictObject({
  type: z.literal("heartbeat"),
  serverTime: timestampSchema,
  withheld: z.boolean(),
});

export const accessLostFrameSchema = z.strictObject({
  type: z.literal("access_lost"),
  code: z.enum(["UNAUTHORIZED", "NOT_FOUND"]),
});

export const eventStreamFrameSchema = z.discriminatedUnion("type", [
  readyFrameSchema,
  eventFrameSchema,
  heartbeatFrameSchema,
  accessLostFrameSchema,
]);

export type ReadyFrame = z.infer<typeof readyFrameSchema>;
export type EventFrame = z.infer<typeof eventFrameSchema>;
export type HeartbeatFrame = z.infer<typeof heartbeatFrameSchema>;
export type AccessLostFrame = z.infer<typeof accessLostFrameSchema>;
export type EventStreamFrame = z.infer<typeof eventStreamFrameSchema>;

export const streamProjectEventsInputSchema = z.strictObject({
  id: idSchema,
  cursor: cursorSchema.optional(),
});

export type StreamProjectEventsInput = z.input<typeof streamProjectEventsInputSchema>;
