import { sql } from "drizzle-orm";

export function oneOf(column: string, values: readonly string[]) {
  return sql.raw(`${column} in (${values.map((value) => `'${value}'`).join(", ")})`);
}

export function isSha256Hex(column: string) {
  return sql.raw(`${column} ~ '^[0-9a-f]{64}$'`);
}
