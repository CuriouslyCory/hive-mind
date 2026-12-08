import { DEFAULT_PAGE_LIMIT } from "@hivemind/contract";
import { type AnyColumn, type SQL, sql } from "drizzle-orm";
import { apiError } from "./authorize";

export interface Position {
  createdAt: string;
  id: string;
}

const POSITION_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
const POSITION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function isPositionTime(value: string): boolean {
  if (!POSITION_TIME.test(value) || Number(value.slice(0, 4)) < 1) return false;
  const seconds = value.slice(0, 19);
  const parsed = new Date(`${seconds}Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 19) === seconds;
}

export function positionOf(createdAt: AnyColumn): SQL<string> {
  return sql<string>`to_char(${createdAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
}

export function after(createdAt: AnyColumn, id: AnyColumn, position: Position): SQL {
  return sql`(${createdAt}, ${id}) > (${position.createdAt}::timestamptz, ${position.id}::uuid)`;
}

export function encodeCursor(position: Position): string {
  return Buffer.from(`${position.createdAt}|${position.id}`).toString("base64url");
}

export function decodeCursor(cursor: string): Position {
  const [createdAt = "", id = "", ...rest] = Buffer.from(cursor, "base64url")
    .toString("utf8")
    .split("|");
  if (rest.length > 0 || !isPositionTime(createdAt) || !POSITION_ID.test(id)) {
    throw apiError("BAD_REQUEST", "The cursor is not one this server returned.");
  }
  return { createdAt, id };
}

export function toPage<Row extends { position: string; id: string }, Item>(
  rows: Row[],
  limit: number,
  toItem: (row: Row) => Item,
): { items: Item[]; nextCursor: string | null } {
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  return {
    items: items.map(toItem),
    nextCursor:
      rows.length > limit && last ? encodeCursor({ createdAt: last.position, id: last.id }) : null,
  };
}

export function pageLimit(limit: number | undefined): number {
  return limit ?? DEFAULT_PAGE_LIMIT;
}
