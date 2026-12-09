import { z } from "zod";

export const idSchema = z.uuid().toLowerCase();

export const timestampSchema = z.iso.datetime({ offset: true });

const CONTROL_CHARACTERS = /\p{Cc}/u;

export function nameSchema(max: number) {
  return z
    .string()
    .min(1)
    .max(max)
    .refine((value) => value.trim().length > 0, "Must not be blank.")
    .refine((value) => !CONTROL_CHARACTERS.test(value), "Must not contain control characters.");
}

export const MAX_PAGE_LIMIT = 100;
export const DEFAULT_PAGE_LIMIT = 50;
export const MAX_CURSOR_LENGTH = 512;

const pageLimitNumberSchema = z.int().min(1).max(MAX_PAGE_LIMIT);

export const pageLimitSchema = z.union([
  pageLimitNumberSchema,
  z
    .string()
    .regex(/^[1-9][0-9]{0,2}$/)
    .transform(Number)
    .pipe(pageLimitNumberSchema),
]);

export const cursorSchema = z
  .string()
  .min(1)
  .max(MAX_CURSOR_LENGTH)
  .regex(/^[A-Za-z0-9_-]+$/, "Must be a cursor returned by a previous page.");

export const paginationInputShape = {
  limit: pageLimitSchema.optional(),
  cursor: cursorSchema.optional(),
};

export function pageSchema<T extends z.ZodType>(item: T) {
  return z.strictObject({
    items: z.array(item).max(MAX_PAGE_LIMIT),
    nextCursor: cursorSchema.nullable(),
  });
}

const utf8 = new TextEncoder();

export function utf8ByteLength(value: string): number {
  return utf8.encode(value).byteLength;
}

export const MAX_MARKDOWN_BYTES = 8 * 1024;

const CONTROL_CHARACTERS_EXCEPT_WHITESPACE = /[^\P{Cc}\t\n\r]/u;

export function markdownSchema(maxBytes: number = MAX_MARKDOWN_BYTES) {
  return z
    .string()
    .min(1)
    .max(maxBytes)
    .refine((value) => value.isWellFormed(), "Must be valid Unicode text.")
    .refine((value) => utf8ByteLength(value) <= maxBytes, `Must be at most ${maxBytes} bytes.`)
    .refine((value) => value.trim().length > 0, "Must not be blank.")
    .refine(
      (value) => !CONTROL_CHARACTERS_EXCEPT_WHITESPACE.test(value),
      "Must not contain control characters other than tabs and line breaks.",
    );
}

export function textSchema(max: number) {
  return nameSchema(max).refine((value) => value.isWellFormed(), "Must be valid Unicode text.");
}

const LINE_SEPARATORS = /[\p{Zl}\p{Zp}]/u;

export function trimmedTextSchema(max: number) {
  return z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((value) => value.isWellFormed(), "Must be valid Unicode text.")
    .refine((value) => !CONTROL_CHARACTERS.test(value), "Must not contain control characters.")
    .refine((value) => !LINE_SEPARATORS.test(value), "Must not contain line separators.");
}

export const decimalStringSchema = z
  .string()
  .max(20)
  .regex(/^(?:0|[1-9][0-9]*)$/, "Must be a decimal integer string.");

export const countSchema = z.int().min(0);

export function boundedListSchema<T extends z.ZodType>(item: T, max: number) {
  return z.strictObject({
    items: z.array(item).max(max),
    complete: z.boolean(),
  });
}
