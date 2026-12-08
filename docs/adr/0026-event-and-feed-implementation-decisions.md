---
status: accepted
date: 2026-12-08
---

# Event and feed implementation decisions

## Context

The decisions below fix how Events are sized and attributed, how the feed is read and how the Event stream is served and decoded. They were recorded as code comments next to the code they constrain until [ADR-0020](0020-no-code-comments.md) banned comments; this ADR collects them so they sit with the other ADRs. [#1](https://github.com/CuriouslyCory/hive-mind/issues/1) is the stack issue. It extends ADR-0010 (realtime over SSE), ADR-0014 (Events written with each mutation) and ADR-0015 (reading Events a newer deployment wrote).

## Decision

### Event sizes and affected records

- `MAX_EVENT_PAYLOAD_BYTES` in `packages/db/src/event.ts` is 60 KiB, enforced by `insertEvent`, so that 4 KiB of the 64 KiB `MAX_EVENT_DTO_BYTES` remains for the DTO's fixed-size fields (ids, type, actor, timestamps). The largest legitimate payload encodes to about 48 KiB, which leaves headroom.
- `MAX_EVENT_STREAM_FRAME_BYTES` in `packages/contract/src/event-stream.ts` is `MAX_EVENT_BYTES` (64 KiB) plus 1 KiB. Every Event field and payload is bounded so its JSON fits 64 KiB even with escaping (contract tests check a maximal Event of each type, and `projectEvent` in `apps/web/src/server/event-projection.ts` refuses a larger one), and the frame wrapper, the `id:` line with a cursor of at most `MAX_CURSOR_LENGTH`, the field names and line breaks fit in the extra 1 KiB. JSON has no raw line breaks, so the data is one `data:` line.
- `EVENT_STREAM_BATCH_MAX_BYTES` in `event-stream.ts` is half of `EVENT_STREAM_MAX_BUFFERED_BYTES`, so one batch in flight and one queued fit together. A batch stops before the Event that would exceed it but always takes at least one Event, which fits because a frame is at most `MAX_EVENT_STREAM_FRAME_BYTES`.
- A `session.attached` Event (`eventPayloads` in `packages/contract/src/event.ts`) carries the Session's new focus in the Event's affected `planId` and `taskId` (both null when cleared) and only the previous focus in its payload (`previousPlanId`, `previousTaskId`), so a dashboard refreshes both the Plan the Session joined and the one it left.
- `endSession` in `packages/db/src/session.ts` writes its `session.ended` Event with the Session's attached Plan and Task as affected records, so the final summary appears in the Plan's log (`hivemind plan log PLAN-N`) as well as in the Session's history.

### Feed query (`packages/db/src/event-feed.ts`)

- `feedBatchStatement` is one statement, so the horizon and the rows come from the same snapshot. Its `batch` CTE is limited before the window function sums sizes, so a poll never reads more than `limit` rows past the cursor, and the horizon is a materialized CTE (an InitPlan parameter), so the scan stays a range over the `(project_id, writer_xid, seq)` index.
- `pollEventFeed` charges each Event `octet_length(payload::text)` plus `FEED_EVENT_OVERHEAD_BYTES`. Postgres' jsonb text form is never shorter than `JSON.stringify` of the same value (it adds a space after each `:` and `,`), so the charge bounds the encoded DTO. A byte budget always admits the first Event, so a poll can progress past a large one, and `next` advances only through returned Events.

### Feed cursors (`packages/contract/src/event-stream.ts`)

- `canonicalDecimal` rejects a decimal string longer than the maximum's digit count before calling `BigInt()`, so a client-supplied cursor cannot make the server parse a huge number.
- Feed cursors are encoded with `btoa` and `atob` over ASCII text, not `Buffer`, so the module runs unchanged in browsers (the dashboard's live updates) and in Node.
- `decodeFeedCursor` rejects a cursor unless re-encoding its decoded text gives the same string, so one feed position has exactly one cursor and padded or otherwise non-canonical base64url aliases are malformed.

### Serving the stream (`apps/web/src/server`)

- `streamHandler` in `api/router.ts` is a dedicated `OpenAPIHandler` with only the stream procedure, shared by `/api/v1` and the dashboard's cookie route so both send the same frames in the same encoding. It alone disables oRPC's event-iterator keepalive, because that timer enqueues comments without regard to backpressure; the engine sends its own heartbeat frames instead (ADR-0010).
- `serveEventStream` in `api/router.ts` sets `x-accel-buffering: no` and `cache-control: no-store` on stream responses, because proxies that buffer responses would hold frames back.
- The memory cap in `realtime/event-stream.ts` counts three frames outside the response queue (`uncountedFrameBytes`), because the queue accepts one frame past its high-water mark and oRPC's encoder holds up to two more (the yielded frame and the `TextEncoderStream`). `queueHighWaterMark` is what remains of `maxBufferedBytes` after one batch in flight and those frames; `streamFrames` polls only while a whole batch fits beside what is queued and drops rows from the batch as it yields them, so a stream's Event bytes stay within the 1 MiB cap.
- `StreamLifecycle` in `realtime/event-stream.ts` owns the stream's deadline, cancellation and memory bound outside the async generator, because a generator paused at `yield` (its consumer stopped pulling) cannot run its own timers. The lifecycle still ends the stream on time and cancels the source, and its `signal` stops the engine even while it waits on the database. On rotation or a finished engine the body closes after the whole frames already queued; on abort, cancel, a slow consumer or a failure it ends at once and drops the queue.
- `StreamLifecycle.wrap` errors the response body with a `DOMException` named `AbortError` when a stream ends at once, because Next.js treats an AbortError from a response body as the end of the response rather than a server failure.
- Next.js reads route segment config statically, so both stream routes (`apps/web/src/app/api/v1/projects/[id]/events/stream/route.ts` and `apps/web/src/app/api/dashboard/projects/[projectId]/events/stream/route.ts`) export the literal `maxDuration = 60` rather than a value derived from the contract. It must equal `EVENT_STREAM_MAX_DURATION_SECONDS` and leave the stream time past `EVENT_STREAM_ROTATE_AFTER_MS`; `apps/web/test/stream-routes.test.ts` checks both.

### Frames and the browser engine

- `eventStreamFrameSchema` in `packages/contract/src/event-stream.ts` may gain frame types in later versions. A client ignores a frame type it does not know, and treats an `event` frame whose Event type it does not know as a change to the whole Project. Only `ready` and `event` frames carry an SSE `id`.
- `interpretSseMessage` in `apps/web/src/lib/project-event-stream.ts` ignores frame types it does not know and never adopts their SSE `id`. Only frames this client understands (`event`, `ready`) move the cursor, so a control frame added by a later server cannot advance the resume position past unseen Events.
- `interpretSseMessage` accepts both oRPC encodings of a frame: the OpenAPI handler sends the frame's JSON as is, and the RPC serializer wraps it as `{ json, meta }` (`unwrapFrame` treats a `json` key without `type` as the wrapper, since every frame has `type`). A generator's return value arrives as an oRPC `done` message, so a returned `access_lost` frame is honoured as terminal and any other `done` is a clean end.
- `readStreamEvent` in `project-event-stream.ts` validates an `event` frame's Event structurally (UUIDs, type syntax, decimal `seq` and `writerXid`), not with the contract's `eventSchema`, so Event types this build does not know, including `event.unavailable` (ADR-0015), are still accepted and refresh conservatively. The payload passes through unvalidated, is read only defensively by filters, and is never rendered.
- `BoundedSseDecoder` in `project-event-stream.ts` reimplements the framing of oRPC's `EventDecoder` (as of `@orpc/standard-server` 1.16.1) and parses each message with oRPC's `decodeEventMessage`, adding a byte bound of `MAX_EVENT_STREAM_FRAME_BYTES`: the text pending for an incomplete message is checked before it is buffered and every complete message before it is parsed, so a stream without message boundaries cannot grow browser memory. It splits a large network chunk into slices of at most that size, decodes with a streaming `TextDecoder` so a UTF-8 sequence split across chunks survives, keeps a 3-character tail so a delimiter straddling two chunks is found, and drops a leading LF after a chunk that ended in CR.

## Consequences

- Raising an Event field or payload bound must keep a maximal Event within `MAX_EVENT_BYTES`, or the frame, batch and memory budgets above no longer hold.
- Every `@orpc/*` upgrade must re-check `BoundedSseDecoder` against the installed `EventDecoder`, and re-check that oRPC's encoder still holds at most two frames outside the queue.
- A new frame type is compatible only if older browsers and CLIs can ignore it; anything that must move the cursor has to be an `event` or `ready` frame.
- Changing `maxDuration`, the rotation time or a stream bound means changing the contract constant, both route files and this ADR together.
