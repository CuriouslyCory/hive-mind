import { getTableColumns, type SQL, sql } from "drizzle-orm";
import {
  type CoordinationContext,
  clockMillisSql,
  dateFromMillis,
  withReadSnapshot,
} from "./coordination.ts";
import { MAX_EVENT_DTO_BYTES, MAX_EVENT_PAYLOAD_BYTES } from "./event.ts";
import { isSeq } from "./event-read.ts";
import type { Db } from "./index.ts";
import type { DbOrTransaction } from "./project.ts";
import { type Event, event } from "./schema/event.ts";

export interface FeedPosition {
  xid: string;
  seq: string;
}

export const FEED_ORIGIN: FeedPosition = { xid: "0", seq: "0" };

export const MAX_FEED_BATCH_EVENTS = 100;

export const FEED_EVENT_OVERHEAD_BYTES = MAX_EVENT_DTO_BYTES - MAX_EVENT_PAYLOAD_BYTES;

const MAX_XID8 = 18_446_744_073_709_551_615n;
const XID8_DECIMAL = /^(?:0|[1-9][0-9]{0,19})$/;

export function isFeedPosition(position: FeedPosition): boolean {
  const { xid, seq } = position;
  return (
    typeof xid === "string" &&
    typeof seq === "string" &&
    XID8_DECIMAL.test(xid) &&
    BigInt(xid) <= MAX_XID8 &&
    isSeq(seq)
  );
}

function assertFeedPosition(position: FeedPosition): void {
  if (!isFeedPosition(position)) {
    throw new Error("A feed position must be a decimal xid8 and a decimal bigint.");
  }
}

export function compareFeedPositions(a: FeedPosition, b: FeedPosition): number {
  assertFeedPosition(a);
  assertFeedPosition(b);
  const byXid = BigInt(a.xid) - BigInt(b.xid);
  const difference = byXid === 0n ? BigInt(a.seq) - BigInt(b.seq) : byXid;
  return difference < 0n ? -1 : difference > 0n ? 1 : 0;
}

export function feedPositionOf(row: Pick<Event, "writerXid" | "seq">): FeedPosition {
  return { xid: row.writerXid, seq: row.seq };
}

const horizonSql = sql`pg_snapshot_xmin(pg_current_snapshot())`;

export async function readFeedHorizon(executor: DbOrTransaction): Promise<string> {
  const result = await executor.execute<{ horizon: string }>(
    sql`select ${horizonSql}::text as horizon`,
  );
  const horizon = result.rows[0]?.horizon;
  if (horizon === undefined) throw new Error("pg_current_snapshot() returned no horizon.");
  return horizon;
}

export interface FeedSnapshotContext extends CoordinationContext {
  fence: FeedPosition;
}

export async function withFeedSnapshot<T>(
  db: Db,
  fn: (context: FeedSnapshotContext) => Promise<T>,
): Promise<T> {
  return withReadSnapshot(db, async (tx) => {
    const result = await tx.execute<{ ms: string; horizon: string }>(
      sql`select ${clockMillisSql} as ms, ${horizonSql}::text as horizon`,
    );
    const row = result.rows[0];
    if (!row) throw new Error("The feed snapshot read nothing.");
    return fn({ tx, now: dateFromMillis(row.ms), fence: { xid: row.horizon, seq: "0" } });
  });
}

export async function isIssuableFeedPosition(
  executor: DbOrTransaction,
  position: FeedPosition,
): Promise<boolean> {
  if (!isFeedPosition(position)) return false;
  const result = await executor.execute<{ issuable: boolean }>(sql`
    select
      ${position.xid}::xid8 <= pg_snapshot_xmax(pg_current_snapshot())
      and ${position.seq}::bigint <= coalesce(
        pg_sequence_last_value(pg_get_serial_sequence('event', 'seq')),
        0
      ) as issuable
  `);
  return result.rows[0]?.issuable === true;
}

export interface FeedBatch {
  events: Event[];
  next: FeedPosition;
  horizon: string;
  withheld: boolean;
  bytes: number;
  truncated: boolean;
}

function eventColumns(): SQL {
  return sql.join(
    Object.entries(getTableColumns(event)).map(
      ([key, column]) => sql`${column} as ${sql.identifier(key)}`,
    ),
    sql`, `,
  );
}

function decodeEvent(row: Record<string, unknown>): Event {
  const decoded: Record<string, unknown> = {};
  for (const [key, column] of Object.entries(getTableColumns(event))) {
    const value = row[key];
    decoded[key] = value === null || value === undefined ? null : column.mapFromDriverValue(value);
  }
  return decoded as Event;
}

export interface FeedPollInput {
  projectId: string;
  after: FeedPosition;
  limit: number;
  maxBytes?: number;
}

export function feedBatchStatement(input: FeedPollInput): SQL {
  const { projectId, after } = input;
  assertFeedPosition(after);
  if (!Number.isSafeInteger(input.limit) || input.limit < 1) {
    throw new Error("limit must be a positive integer.");
  }
  const limit = Math.min(input.limit, MAX_FEED_BATCH_EVENTS);
  const { maxBytes } = input;
  if (maxBytes !== undefined && (!Number.isSafeInteger(maxBytes) || maxBytes < 1)) {
    throw new Error("maxBytes must be a positive integer.");
  }
  const withinBudget =
    maxBytes === undefined ? sql`true` : sql`costed."feedRunningBytes" <= ${maxBytes}::bigint`;

  return sql`
    with feed_horizon as materialized (
      select ${horizonSql} as h
    ),
    batch as (
      select ${eventColumns()},
        octet_length(${event.payload}::text) + ${FEED_EVENT_OVERHEAD_BYTES}::int as "feedBytes"
      from ${event}
      where ${event.projectId} = ${projectId}::uuid
        and ${event.writerXid} < (select h from feed_horizon)
        and (${event.writerXid}, ${event.seq}) > (${after.xid}::xid8, ${after.seq}::bigint)
      order by ${event.writerXid}, ${event.seq}
      limit ${limit}::int
    ),
    costed as (
      select batch.*,
        sum("feedBytes") over w as "feedRunningBytes",
        row_number() over w as "feedRow",
        count(*) over () as "feedBatchRows"
      from batch
      window w as (order by "writerXid", "seq" rows between unbounded preceding and current row)
    )
    select
      feed_horizon.h::text as "feedHorizon",
      exists (
        select 1 from ${event}
        where ${event.projectId} = ${projectId}::uuid and ${event.writerXid} >= feed_horizon.h
      ) as "feedWithheld",
      costed.*
    from feed_horizon
    left join costed on costed."feedRow" = 1 or ${withinBudget}
    order by costed."writerXid", costed."seq"
  `;
}

export async function pollEventFeed(db: DbOrTransaction, input: FeedPollInput): Promise<FeedBatch> {
  const result = await db.execute<Record<string, unknown>>(feedBatchStatement(input));
  const [first] = result.rows;
  if (!first) throw new Error("The feed poll returned no horizon.");
  const events: Event[] = [];
  let bytes = 0;
  for (const row of result.rows) {
    if (row.id === null || row.id === undefined) continue;
    events.push(decodeEvent(row));
    bytes += Number(row.feedBytes);
  }
  const last = events.at(-1);
  return {
    events,
    next: last ? feedPositionOf(last) : input.after,
    horizon: String(first.feedHorizon),
    withheld: first.feedWithheld === true,
    bytes,
    truncated: events.length < Number(first.feedBatchRows ?? 0),
  };
}
