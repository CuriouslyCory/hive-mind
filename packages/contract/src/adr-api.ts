import { z } from "zod";
import {
  ADR_SLUG_PATTERN,
  ADR_STATUSES,
  MAX_ADR_FILE_BYTES,
  MAX_ADR_NUMBER,
  MAX_ADR_SLUG_LENGTH,
  MAX_ADR_TITLE_LENGTH,
  MIN_ADR_NUMBER,
  parseAdrFileName,
  renderAdrTemplate,
} from "./adr.ts";
import { actorSchema } from "./auth.ts";
import {
  boundedListSchema,
  countSchema,
  cursorSchema,
  idSchema,
  MAX_PAGE_LIMIT,
  paginationInputShape,
  textSchema,
  timestampSchema,
  utf8ByteLength,
} from "./common.ts";
import { ADR_SYNC_CHANGE_KINDS } from "./event.ts";
import { actorSessionInputShape } from "./plan.ts";
import { contentHashSchema } from "./scope.ts";
import { gitBranchSchema, gitCommitSchema } from "./session.ts";

export const ADR_STATES = ["reserved", "published", "removed"] as const;

export const MAX_ADR_SUPERSEDES = 64;
export const MAX_ADR_PROBLEMS = 16;
export const MAX_ADR_WARNINGS = 32;
export const MAX_ADR_PROBLEM_MESSAGE_LENGTH = 500;
export const MAX_ADR_CONTENT_LENGTH = MAX_ADR_FILE_BYTES;
export const MAX_ADR_CONTENT_BATCH_FILES = 50;
export const MAX_ADR_SYNC_ENTRIES = 1000;
export const MAX_ADR_SYNC_CHANGES = 2 * MAX_ADR_SYNC_ENTRIES;
export const MAX_ADR_SYNC_WARNINGS = 500;
export const MAX_ADR_FLOOR_ADVANCE = 100;
export const MAX_ADR_DIRECTORY_BYTES = 256;
export const MAX_ADR_FILE_NAME_LENGTH = 4 + 1 + MAX_ADR_SLUG_LENGTH + 3;
export const MAX_ADR_PATH_LENGTH = MAX_ADR_DIRECTORY_BYTES + 1 + MAX_ADR_FILE_NAME_LENGTH;
export const MAX_ADR_UPLOAD_BODY_BYTES = 256 * 1024;

export const adrStateSchema = z.enum(ADR_STATES);

export type AdrState = z.infer<typeof adrStateSchema>;

export const adrStatusSchema = z.enum(ADR_STATUSES);

export const adrNumberSchema = z.int().min(MIN_ADR_NUMBER).max(MAX_ADR_NUMBER);

export const adrNumberParamSchema = z.union([
  adrNumberSchema,
  z
    .string()
    .regex(/^[1-9][0-9]{0,3}$/, "Must be an ADR number from 1 to 9999, without leading zeros.")
    .transform(Number)
    .pipe(adrNumberSchema),
]);

export const adrTitleSchema = textSchema(MAX_ADR_TITLE_LENGTH);

export const newAdrTitleSchema = adrTitleSchema.refine(
  (title) => renderAdrTemplate({ title, date: "2000-01-01" }).ok,
  "Must read back unchanged as a markdown H1: no leading or trailing spaces or closing #.",
);

export const adrSlugSchema = z
  .string()
  .min(1)
  .max(MAX_ADR_SLUG_LENGTH)
  .regex(ADR_SLUG_PATTERN, "Use lowercase letters and digits joined by single hyphens.");

export const adrDateSchema = z.iso.date();

export const adrFileNameSchema = z
  .string()
  .min(1)
  .max(MAX_ADR_FILE_NAME_LENGTH)
  .refine(
    (name) => parseAdrFileName(name).ok,
    "Must be an ADR file name: NNNN-slug.md with a number from 0001 to 9999.",
  );

const UNSAFE_PATH_CHARACTERS = /[\p{Cc}\\]/u;

export function isAdrDirectory(value: string): boolean {
  if (!value.isWellFormed() || utf8ByteLength(value) > MAX_ADR_DIRECTORY_BYTES) return false;
  if (UNSAFE_PATH_CHARACTERS.test(value)) return false;
  const segments = value.split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
    return false;
  }
  return value === "docs/adr" || value.endsWith("/docs/adr");
}

export const adrDirectorySchema = z
  .string()
  .min(1)
  .max(MAX_ADR_DIRECTORY_BYTES)
  .refine(isAdrDirectory, "Must be a repository-relative path ending in docs/adr.");

export const adrPathSchema = z
  .string()
  .min(1)
  .max(MAX_ADR_PATH_LENGTH)
  .regex(
    /(?:^|\/)docs\/adr\/[0-9]{4}-[a-z0-9]+(?:-[a-z0-9]+)*\.md$/,
    "Must be a path ending in docs/adr/NNNN-slug.md.",
  );

export const adrProblemSchema = z.strictObject({
  code: z
    .string()
    .max(64)
    .regex(/^ADR_[A-Z0-9_]+$/),
  message: z.string().min(1).max(MAX_ADR_PROBLEM_MESSAGE_LENGTH),
});

export type AdrProblem = z.infer<typeof adrProblemSchema>;

export const adrReservationSchema = z.strictObject({
  title: adrTitleSchema,
  slug: adrSlugSchema,
  gitBranch: gitBranchSchema.nullable(),
  reservedBy: actorSchema,
  sessionId: idSchema.nullable(),
  reservedAt: timestampSchema,
});

export type AdrReservation = z.infer<typeof adrReservationSchema>;

const adrSummaryShape = {
  id: idSchema,
  projectId: idSchema,
  number: adrNumberSchema,
  state: adrStateSchema,
  title: adrTitleSchema,
  slug: adrSlugSchema,
  path: adrPathSchema.nullable(),
  status: adrStatusSchema.nullable(),
  date: adrDateSchema.nullable(),
  supersedes: z.array(adrNumberSchema).max(MAX_ADR_SUPERSEDES),
  contentSha256: contentHashSchema.nullable(),
  commitSha: gitCommitSchema.nullable(),
  syncedAt: timestampSchema.nullable(),
  reservation: adrReservationSchema.nullable(),
  reservationTaken: z.boolean(),
  warningCount: countSchema,
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
};

export const adrSummarySchema = z.strictObject(adrSummaryShape);

export type AdrSummary = z.infer<typeof adrSummarySchema>;

export const adrSchema = z.strictObject({
  ...adrSummaryShape,
  content: z.string().min(1).max(MAX_ADR_CONTENT_LENGTH).nullable(),
  supersededBy: z.array(adrNumberSchema).max(MAX_ADR_NUMBER),
  warnings: z.array(adrProblemSchema).max(MAX_ADR_WARNINGS),
});

export type Adr = z.infer<typeof adrSchema>;

export const adrSyncStateSchema = z.strictObject({
  commitSha: gitCommitSchema,
  syncedAt: timestampSchema,
  syncedBy: actorSchema,
});

export type AdrSyncState = z.infer<typeof adrSyncStateSchema>;

export const listAdrsInputSchema = z.strictObject({
  id: idSchema,
  status: adrStatusSchema.optional(),
  state: adrStateSchema.optional(),
  ...paginationInputShape,
});

export type ListAdrsInput = z.input<typeof listAdrsInputSchema>;

export const adrPageSchema = z.strictObject({
  items: z.array(adrSummarySchema).max(MAX_PAGE_LIMIT),
  nextCursor: cursorSchema.nullable(),
  lastSync: adrSyncStateSchema.nullable(),
});

export type AdrPage = z.infer<typeof adrPageSchema>;

export const reserveAdrInputSchema = z.strictObject({
  id: idSchema,
  adrId: idSchema,
  title: newAdrTitleSchema,
  slug: adrSlugSchema,
  floor: z.int().min(0).max(MAX_ADR_NUMBER).optional(),
  gitBranch: gitBranchSchema.optional(),
  ...actorSessionInputShape,
});

export type ReserveAdrInput = z.input<typeof reserveAdrInputSchema>;

export const reserveAdrOutputSchema = z.strictObject({
  adr: adrSchema,
  created: z.boolean(),
});

export type ReserveAdrOutput = z.infer<typeof reserveAdrOutputSchema>;

export const getAdrInputSchema = z.strictObject({
  id: idSchema,
  number: adrNumberParamSchema,
});

export type GetAdrInput = z.input<typeof getAdrInputSchema>;

export const getAdrOutputSchema = z.strictObject({
  adr: adrSchema,
  lastSync: adrSyncStateSchema.nullable(),
});

export type GetAdrOutput = z.infer<typeof getAdrOutputSchema>;

function distinct<T>(items: readonly T[], key: (item: T) => string): boolean {
  return new Set(items.map(key)).size === items.length;
}

export const adrContentFileSchema = z.strictObject({
  sha256: contentHashSchema,
  content: z.string().max(MAX_ADR_CONTENT_LENGTH),
});

export const uploadAdrContentsInputSchema = z.strictObject({
  id: idSchema,
  files: z
    .array(adrContentFileSchema)
    .min(1)
    .max(MAX_ADR_CONTENT_BATCH_FILES)
    .refine((files) => distinct(files, (file) => file.sha256), "Each sha256 may appear once."),
});

export type UploadAdrContentsInput = z.input<typeof uploadAdrContentsInputSchema>;

export const adrContentResultSchema = z.strictObject({
  sha256: contentHashSchema,
  valid: z.boolean(),
  created: z.boolean(),
  errors: z.array(adrProblemSchema).max(MAX_ADR_PROBLEMS),
  warnings: z.array(adrProblemSchema).max(MAX_ADR_PROBLEMS),
});

export type AdrContentResult = z.infer<typeof adrContentResultSchema>;

export const uploadAdrContentsOutputSchema = z.strictObject({
  files: z.array(adrContentResultSchema).max(MAX_ADR_CONTENT_BATCH_FILES),
});

export type UploadAdrContentsOutput = z.infer<typeof uploadAdrContentsOutputSchema>;

export const adrSyncEntrySchema = z.strictObject({
  fileName: adrFileNameSchema,
  sha256: contentHashSchema,
});

export const syncAdrsInputSchema = z.strictObject({
  id: idSchema,
  commitSha: gitCommitSchema,
  baseCommitSha: gitCommitSchema.nullable(),
  forced: z.boolean().optional(),
  directory: adrDirectorySchema,
  entries: z
    .array(adrSyncEntrySchema)
    .max(MAX_ADR_SYNC_ENTRIES)
    .refine(
      (entries) => distinct(entries, (entry) => entry.fileName),
      "Each file name may appear once.",
    ),
  ...actorSessionInputShape,
});

export type SyncAdrsInput = z.input<typeof syncAdrsInputSchema>;

export const adrChangeSchema = z.strictObject({
  number: adrNumberSchema,
  change: z.enum(ADR_SYNC_CHANGE_KINDS),
  path: adrPathSchema,
  statusFrom: adrStatusSchema.nullable(),
  statusTo: adrStatusSchema.nullable(),
});

export type AdrChange = z.infer<typeof adrChangeSchema>;

export const adrSyncWarningSchema = z.strictObject({
  number: adrNumberSchema,
  path: adrPathSchema,
  ...adrProblemSchema.shape,
});

export type AdrSyncWarning = z.infer<typeof adrSyncWarningSchema>;

export const syncAdrsOutputSchema = z.strictObject({
  changed: z.boolean(),
  lastSync: adrSyncStateSchema,
  previousCommitSha: gitCommitSchema.nullable(),
  forced: z.boolean(),
  added: countSchema,
  updated: countSchema,
  removed: countSchema,
  unchanged: countSchema,
  changes: z.array(adrChangeSchema).max(MAX_ADR_SYNC_CHANGES),
  warnings: boundedListSchema(adrSyncWarningSchema, MAX_ADR_SYNC_WARNINGS),
});

export type SyncAdrsOutput = z.infer<typeof syncAdrsOutputSchema>;
