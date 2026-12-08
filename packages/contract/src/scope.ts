import { z } from "zod";
import {
  countSchema,
  cursorSchema,
  idSchema,
  MAX_PAGE_LIMIT,
  pageSchema,
  paginationInputShape,
  timestampSchema,
  utf8ByteLength,
} from "./common.ts";

export const MAX_SCOPE_VALUE_BYTES = 256;
export const MAX_DECLARED_SCOPES_PER_SESSION = 32;
export const MAX_TOUCHED_SCOPES_PER_SESSION = 96;

export const MAX_COLLECTION_BATCH_PATHS = 16;
export const MAX_COLLECTION_PATHS = 1024;

export const OVERLAP_STATE_BUDGET = 65_536;
export const OVERLAP_COMPARISON_BUDGET = 4096;
export const MAX_OVERLAP_WITNESS_LENGTH = 1024;

export const SCOPE_SOURCES = ["declared", "touched"] as const;

export const scopeSourceSchema = z.enum(SCOPE_SOURCES);

export type ScopeSource = z.infer<typeof scopeSourceSchema>;

function withinScopeBytes(value: string): boolean {
  return value.isWellFormed() && utf8ByteLength(value) <= MAX_SCOPE_VALUE_BYTES;
}

function validSegments(value: string): boolean {
  return value.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..");
}

const UNSUPPORTED_GLOB_CHARACTERS = /[\p{Cc}\\[\]{}]/u;
const EXTGLOB = /[?*+@!]\(/;

export function isDeclaredScopePattern(value: string): boolean {
  if (value === "" || !withinScopeBytes(value)) return false;
  if (UNSUPPORTED_GLOB_CHARACTERS.test(value) || value.startsWith("!") || EXTGLOB.test(value)) {
    return false;
  }
  if (!validSegments(value)) return false;
  return value.split("/").every((segment) => segment === "**" || !segment.includes("**"));
}

export function isTouchedPath(value: string): boolean {
  return value !== "" && withinScopeBytes(value) && !value.includes("\0") && validSegments(value);
}

export const declaredScopePatternSchema = z
  .string()
  .min(1)
  .max(MAX_SCOPE_VALUE_BYTES)
  .refine(isDeclaredScopePattern, "Must be a repository-relative glob of at most 256 bytes.");

export const touchedPathSchema = z
  .string()
  .min(1)
  .max(MAX_SCOPE_VALUE_BYTES)
  .refine(isTouchedPath, "Must be a repository-relative path of at most 256 bytes.");

export function compareTouchedPaths(a: string, b: string): number {
  const left = a[Symbol.iterator]();
  const right = b[Symbol.iterator]();
  for (;;) {
    const l = left.next();
    const r = right.next();
    if (l.done || r.done) return (l.done ? 0 : 1) - (r.done ? 0 : 1);
    const difference = (l.value.codePointAt(0) ?? 0) - (r.value.codePointAt(0) ?? 0);
    if (difference !== 0) return difference;
  }
}

export function touchedPathsManifestText(paths: readonly string[]): string {
  return [...new Set(paths)]
    .sort(compareTouchedPaths)
    .map((path) => `${path}\0`)
    .join("");
}

export async function touchedPathsContentHash(paths: readonly string[]): Promise<string> {
  const bytes = new TextEncoder().encode(touchedPathsManifestText(paths));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export const contentHashSchema = z
  .string()
  .regex(/^[0-9a-f]{64}$/, "Must be a lowercase hex SHA-256 digest.");

export const scopeValueSchema = z
  .string()
  .min(1)
  .max(MAX_SCOPE_VALUE_BYTES)
  .refine(withinScopeBytes, "Must be at most 256 bytes.");

export const scopeSchema = z.strictObject({
  id: idSchema,
  projectId: idSchema,
  sessionId: idSchema,
  source: scopeSourceSchema,
  value: scopeValueSchema,
  createdAt: timestampSchema,
});

export type Scope = z.infer<typeof scopeSchema>;

export const scopePageSchema = pageSchema(scopeSchema);

export type ScopePage = z.infer<typeof scopePageSchema>;

export const listSessionScopesInputSchema = z.strictObject({
  id: idSchema,
  sessionId: idSchema,
  source: scopeSourceSchema.optional(),
  ...paginationInputShape,
});

export type ListSessionScopesInput = z.input<typeof listSessionScopesInputSchema>;

export const addSessionScopeInputSchema = z.strictObject({
  id: idSchema,
  sessionId: idSchema,
  pattern: declaredScopePatternSchema,
});

export type AddSessionScopeInput = z.input<typeof addSessionScopeInputSchema>;

export const addSessionScopeOutputSchema = z.strictObject({
  scope: scopeSchema,
  created: z.boolean(),
});

export type AddSessionScopeOutput = z.infer<typeof addSessionScopeOutputSchema>;

export const removeSessionScopeInputSchema = z.strictObject({
  id: idSchema,
  sessionId: idSchema,
  scopeId: idSchema,
});

export type RemoveSessionScopeInput = z.input<typeof removeSessionScopeInputSchema>;

export const removeSessionScopeOutputSchema = z.strictObject({
  id: idSchema,
  sessionId: idSchema,
  removed: z.boolean(),
});

export type RemoveSessionScopeOutput = z.infer<typeof removeSessionScopeOutputSchema>;

export const OVERLAP_KINDS = ["overlap", "possible"] as const;

export const overlapKindSchema = z.enum(OVERLAP_KINDS);

export const overlapScopeSchema = z.strictObject({
  id: idSchema,
  source: scopeSourceSchema,
  value: scopeValueSchema,
});

export const overlapSchema = z.strictObject({
  sessionId: idSchema,
  otherSessionId: idSchema,
  scope: overlapScopeSchema,
  otherScope: overlapScopeSchema,
  kind: overlapKindSchema,
  witness: z.string().min(1).max(MAX_OVERLAP_WITNESS_LENGTH).nullable(),
});

export type Overlap = z.infer<typeof overlapSchema>;

export const checkSessionOverlapsInputSchema = z.strictObject({
  id: idSchema,
  sessionId: idSchema,
  ...paginationInputShape,
});

export type CheckSessionOverlapsInput = z.input<typeof checkSessionOverlapsInputSchema>;

export const overlapPageSchema = z.strictObject({
  items: z.array(overlapSchema).max(MAX_PAGE_LIMIT),
  nextCursor: cursorSchema.nullable(),
  complete: z.boolean(),
  incompleteSessionIds: z.array(idSchema).max(MAX_PAGE_LIMIT + 1),
});

export type OverlapPage = z.infer<typeof overlapPageSchema>;

const collectionPathShape = {
  id: idSchema,
  sessionId: idSchema,
  collectionId: idSchema,
};

export const registerCollectionManifestInputSchema = z
  .strictObject({
    ...collectionPathShape,
    pathCount: z.int().min(0).max(MAX_COLLECTION_PATHS),
    batchCount: z.int().min(0).max(MAX_COLLECTION_PATHS),
    omittedPathCount: countSchema,
    contentHash: contentHashSchema,
  })
  .refine(
    ({ pathCount, batchCount }) =>
      batchCount <= pathCount && batchCount >= Math.ceil(pathCount / MAX_COLLECTION_BATCH_PATHS),
    "batchCount must fit pathCount: at most 16 paths and at least one path per batch.",
  );

export type RegisterCollectionManifestInput = z.input<typeof registerCollectionManifestInputSchema>;

export const uploadCollectionBatchInputSchema = z.strictObject({
  ...collectionPathShape,
  batchIndex: z
    .int()
    .min(0)
    .max(MAX_COLLECTION_PATHS - 1),
  paths: z
    .array(touchedPathSchema)
    .min(1)
    .max(MAX_COLLECTION_BATCH_PATHS)
    .refine(
      (paths) =>
        paths.every((path, i) => i === 0 || compareTouchedPaths(paths[i - 1] ?? "", path) < 0),
      "Paths must be distinct and in ascending order.",
    ),
});

export type UploadCollectionBatchInput = z.input<typeof uploadCollectionBatchInputSchema>;

export const finalizeCollectionInputSchema = z.strictObject(collectionPathShape);

export type FinalizeCollectionInput = z.input<typeof finalizeCollectionInputSchema>;

export const collectionStateSchema = z.strictObject({
  collectionId: idSchema,
  sessionId: idSchema,
  pathCount: countSchema.nullable(),
  batchCount: countSchema.nullable(),
  omittedPathCount: countSchema.nullable(),
  receivedBatchCount: countSchema,
  finalized: z.boolean(),
  collectionComplete: z.boolean(),
  historicalScopeComplete: z.boolean(),
  scopeComplete: z.boolean(),
});

export type CollectionState = z.infer<typeof collectionStateSchema>;

export const collectionOutputSchema = z.strictObject({
  collection: collectionStateSchema,
  changed: z.boolean(),
});

export type CollectionOutput = z.infer<typeof collectionOutputSchema>;

export const uploadCollectionBatchOutputSchema = z.strictObject({
  collection: collectionStateSchema,
  changed: z.boolean(),
  storedPathCount: countSchema,
  overCapacityPathCount: countSchema,
});

export type UploadCollectionBatchOutput = z.infer<typeof uploadCollectionBatchOutputSchema>;
