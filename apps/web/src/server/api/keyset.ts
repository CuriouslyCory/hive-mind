import { createHash } from "node:crypto";
import { apiError } from "./authorize";

const VERSION = "c1";

export type CursorScope = readonly (string | number | null | undefined)[];

function scopeHash(scope: CursorScope): string {
  return createHash("sha256")
    .update(JSON.stringify(scope.map((part) => part ?? null)))
    .digest("base64url")
    .slice(0, 16);
}

export function encodeKeysetCursor(scope: CursorScope, position: readonly string[]): string {
  return Buffer.from([VERSION, scopeHash(scope), ...position].join("|")).toString("base64url");
}

export interface PositionField {
  test(part: string): boolean;
}

export function decodeKeysetCursor(
  scope: CursorScope,
  cursor: string,
  fields: readonly PositionField[],
): string[] {
  const [version, hash, ...position] = Buffer.from(cursor, "base64url").toString("utf8").split("|");
  const valid =
    version === VERSION &&
    hash === scopeHash(scope) &&
    position.length === fields.length &&
    position.every((part, index) => fields[index]?.test(part));
  if (!valid) throw invalidCursor();
  return position;
}

export function invalidCursor() {
  return apiError("BAD_REQUEST", "The cursor is not one this list returned.");
}

const DECIMAL = /^(?:0|[1-9][0-9]*)$/;

function decimalWithin(min: bigint, max: bigint): PositionField {
  const maxDigits = max.toString().length;
  return {
    test: (part) =>
      DECIMAL.test(part) && part.length <= maxDigits && BigInt(part) >= min && BigInt(part) <= max,
  };
}

export const SEQ_POSITION = decimalWithin(0n, 9_223_372_036_854_775_807n);
export const INT4_POSITION = decimalWithin(1n, 2_147_483_647n);
export const EPOCH_MS_POSITION = decimalWithin(0n, 253_402_300_799_999n);
export const SAFE_INTEGER_POSITION = decimalWithin(0n, BigInt(Number.MAX_SAFE_INTEGER));
export const UUID_POSITION = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
