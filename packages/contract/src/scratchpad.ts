import { z } from "zod";
import { actorSchema } from "./auth.ts";
import {
  boundedListSchema,
  countSchema,
  decimalStringSchema,
  idSchema,
  markdownSchema,
  pageSchema,
  paginationInputShape,
  textSchema,
  timestampSchema,
} from "./common.ts";
import {
  actorSessionInputShape,
  decisionTextSchema,
  planKeySchema,
  planRefSchema,
  planSummarySchema,
} from "./plan.ts";
import { MAX_DECLARED_SCOPES_PER_SESSION, scopeSchema } from "./scope.ts";
import { sessionSchema } from "./session.ts";
import { taskSchema } from "./task.ts";

export const ACTIVE_THREADS_KEY = "active-threads";
export const PROJECT_PLAN_KEY = "project-plan";
export const ISSUES_BACKLOG_KEY = "issues-backlog";

export const BUILT_IN_SCRATCHPAD_KEYS = [
  ACTIVE_THREADS_KEY,
  PROJECT_PLAN_KEY,
  ISSUES_BACKLOG_KEY,
] as const;

export type BuiltInScratchpadKey = (typeof BUILT_IN_SCRATCHPAD_KEYS)[number];

export const SCRATCHPAD_KINDS = [
  "active_threads",
  "project_plan",
  "issues_backlog",
  "custom",
] as const;

export const scratchpadKindSchema = z.enum(SCRATCHPAD_KINDS);

export type ScratchpadKind = z.infer<typeof scratchpadKindSchema>;

export const BUILT_IN_SCRATCHPADS: {
  readonly [K in BuiltInScratchpadKey]: {
    kind: Exclude<ScratchpadKind, "custom">;
    title: string;
    purpose: string;
  };
} = {
  [ACTIVE_THREADS_KEY]: {
    kind: "active_threads",
    title: "Active threads",
    purpose:
      "Live Sessions with their focus, claims, last heartbeat and Scopes, and recent handoffs. Derived when read.",
  },
  [PROJECT_PLAN_KEY]: {
    kind: "project_plan",
    title: "Project plan",
    purpose:
      "The team's overview of goals and priorities, shown with the current Plans, blockers and decisions.",
  },
  [ISSUES_BACKLOG_KEY]: {
    kind: "issues_backlog",
    title: "Issues & backlog",
    purpose: "The ordered issue backlog. Reserved; not available yet.",
  },
};

export function isBuiltInScratchpadKey(key: string): key is BuiltInScratchpadKey {
  return (BUILT_IN_SCRATCHPAD_KEYS as readonly string[]).includes(key);
}

export const MAX_SCRATCHPAD_KEY_LENGTH = 48;
export const MAX_SCRATCHPAD_TITLE_LENGTH = 120;
export const MAX_SCRATCHPAD_PURPOSE_LENGTH = 280;
export const MAX_SCRATCHPAD_BODY_BYTES = 8 * 1024;
export const MAX_SCRATCHPAD_NOTE_BYTES = 4 * 1024;
export const MAX_SCRATCHPAD_LINKS = 8;
export const MAX_SCRATCHPAD_LINK_URL_LENGTH = 512;
export const MAX_OPEN_SCRATCHPADS = 100;
export const MAX_PINNED_SCRATCHPADS = 10;
export const MAX_SCRATCHPAD_REVISION = 2_147_483_647;

export const SCRATCHPAD_KEY_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const scratchpadKeySchema = z
  .string()
  .min(1)
  .max(MAX_SCRATCHPAD_KEY_LENGTH)
  .regex(
    SCRATCHPAD_KEY_PATTERN,
    "Must be lowercase letters and digits in words joined by hyphens, starting with a letter.",
  )
  .refine((key) => !UUID_SHAPE.test(key), "Must not have the shape of a UUID.");

export const customScratchpadKeySchema = scratchpadKeySchema.refine(
  (key) => !isBuiltInScratchpadKey(key),
  `Must not be a built-in key (${BUILT_IN_SCRATCHPAD_KEYS.join(", ")}).`,
);

export const scratchpadRefSchema = z.union([idSchema, scratchpadKeySchema]);

export type ScratchpadRef = z.infer<typeof scratchpadRefSchema>;

export const scratchpadTitleSchema = textSchema(MAX_SCRATCHPAD_TITLE_LENGTH);

export const scratchpadPurposeSchema = textSchema(MAX_SCRATCHPAD_PURPOSE_LENGTH);

export const scratchpadBodySchema = markdownSchema(MAX_SCRATCHPAD_BODY_BYTES);

export const scratchpadNoteTextSchema = markdownSchema(MAX_SCRATCHPAD_NOTE_BYTES);

export const scratchpadRevisionSchema = z.int().min(0).max(MAX_SCRATCHPAD_REVISION);

const PRINTABLE_ASCII = /^[\x21-\x7e]+$/;

export function isEvidenceUrl(value: string): boolean {
  if (!PRINTABLE_ASCII.test(value)) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return false;
  return url.hostname !== "" && url.username === "" && url.password === "";
}

export const evidenceUrlSchema = z
  .string()
  .min(1)
  .max(MAX_SCRATCHPAD_LINK_URL_LENGTH)
  .refine(
    isEvidenceUrl,
    "Use an http or https URL of printable ASCII (percent-encode the rest), without credentials.",
  );

export const scratchpadLinkInputSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("plan"), planRef: planRefSchema }),
  z.strictObject({ kind: z.literal("task"), taskId: idSchema }),
  z.strictObject({ kind: z.literal("session"), sessionId: idSchema }),
  z.strictObject({ kind: z.literal("url"), url: evidenceUrlSchema }),
]);

export type ScratchpadLinkInput = z.infer<typeof scratchpadLinkInputSchema>;

export const scratchpadLinkSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("plan"), planId: idSchema, planKey: planKeySchema }),
  z.strictObject({ kind: z.literal("task"), taskId: idSchema, planId: idSchema }),
  z.strictObject({ kind: z.literal("session"), sessionId: idSchema }),
  z.strictObject({ kind: z.literal("url"), url: evidenceUrlSchema }),
]);

export type ScratchpadLink = z.infer<typeof scratchpadLinkSchema>;

const linkInputsSchema = z.array(scratchpadLinkInputSchema).max(MAX_SCRATCHPAD_LINKS);
const linksSchema = z.array(scratchpadLinkSchema).max(MAX_SCRATCHPAD_LINKS);

const scratchpadSummaryShape = {
  id: idSchema,
  projectId: idSchema,
  key: scratchpadKeySchema,
  kind: scratchpadKindSchema,
  title: scratchpadTitleSchema,
  purpose: scratchpadPurposeSchema.nullable(),
  writable: z.boolean(),
  revision: scratchpadRevisionSchema,
  pinned: z.boolean(),
  pinnedPosition: z.int().min(1).max(MAX_PINNED_SCRATCHPADS).nullable(),
  archivedAt: timestampSchema.nullable(),
  createdBy: actorSchema.nullable(),
  updatedBy: actorSchema.nullable(),
  updatedSessionId: idSchema.nullable(),
  createdAt: timestampSchema.nullable(),
  updatedAt: timestampSchema.nullable(),
};

export const scratchpadSummarySchema = z.strictObject(scratchpadSummaryShape);

export type ScratchpadSummary = z.infer<typeof scratchpadSummarySchema>;

export const scratchpadSchema = z.strictObject({
  ...scratchpadSummaryShape,
  body: scratchpadBodySchema.nullable(),
  links: linksSchema,
});

export type Scratchpad = z.infer<typeof scratchpadSchema>;

export const MAX_ACTIVE_THREADS = 20;
export const MAX_THREAD_CLAIMS = 10;
export const MAX_HANDOFFS = 10;
export const MAX_PROJECT_PLAN_ITEMS = 20;
export const MAX_PROJECT_PLAN_DECISIONS = 10;

export const activeSessionSchema = z.strictObject({
  session: sessionSchema,
  claims: boundedListSchema(taskSchema, MAX_THREAD_CLAIMS),
  declaredScopes: z.array(scopeSchema).max(MAX_DECLARED_SCOPES_PER_SESSION),
  touchedScopeCount: countSchema,
});

export type ActiveSession = z.infer<typeof activeSessionSchema>;

export const activeThreadSchema = z.strictObject({
  groupBy: z.enum(["session"]),
  groupId: idSchema,
  sessions: z.array(activeSessionSchema).min(1).max(MAX_ACTIVE_THREADS),
});

export type ActiveThread = z.infer<typeof activeThreadSchema>;

export const activeThreadsViewSchema = z
  .strictObject({
    kind: z.literal("active_threads"),
    asOf: timestampSchema,
    threads: boundedListSchema(activeThreadSchema, MAX_ACTIVE_THREADS),
    handoffs: boundedListSchema(sessionSchema, MAX_HANDOFFS),
  })
  .refine(
    (view) =>
      view.threads.items.reduce((total, thread) => total + thread.sessions.length, 0) <=
      MAX_ACTIVE_THREADS,
    `Must hold at most ${MAX_ACTIVE_THREADS} Sessions across all threads.`,
  );

export type ActiveThreadsView = z.infer<typeof activeThreadsViewSchema>;

export const planDecisionSchema = z.strictObject({
  eventId: idSchema,
  planId: idSchema,
  planKey: planKeySchema,
  text: decisionTextSchema,
  actor: actorSchema,
  actorSessionId: idSchema.nullable(),
  createdAt: timestampSchema,
});

export type PlanDecision = z.infer<typeof planDecisionSchema>;

export const projectPlanViewSchema = z.strictObject({
  kind: z.literal("project_plan"),
  asOf: timestampSchema,
  plans: boundedListSchema(planSummarySchema, MAX_PROJECT_PLAN_ITEMS),
  blockers: boundedListSchema(taskSchema, MAX_PROJECT_PLAN_ITEMS),
  decisions: boundedListSchema(planDecisionSchema, MAX_PROJECT_PLAN_DECISIONS),
});

export type ProjectPlanView = z.infer<typeof projectPlanViewSchema>;

export const issuesBacklogViewSchema = z.strictObject({
  kind: z.literal("issues_backlog"),
  available: z.boolean(),
});

export type IssuesBacklogView = z.infer<typeof issuesBacklogViewSchema>;

export const scratchpadViewSchema = z.discriminatedUnion("kind", [
  activeThreadsViewSchema,
  projectPlanViewSchema,
  issuesBacklogViewSchema,
]);

export type ScratchpadView = z.infer<typeof scratchpadViewSchema>;

export const SCRATCHPAD_LIST_STATES = ["open", "archived"] as const;

export type ScratchpadListState = (typeof SCRATCHPAD_LIST_STATES)[number];

export const listScratchpadsInputSchema = z.strictObject({
  id: idSchema,
  state: z.enum(SCRATCHPAD_LIST_STATES).optional(),
  ...paginationInputShape,
});

export type ListScratchpadsInput = z.input<typeof listScratchpadsInputSchema>;

export const scratchpadPageSchema = pageSchema(scratchpadSummarySchema);

export type ScratchpadPage = z.infer<typeof scratchpadPageSchema>;

export const createScratchpadInputSchema = z.strictObject({
  id: idSchema,
  scratchpadId: idSchema.refine(
    (id) => id[14] !== "5",
    "Must not be a version 5 UUID: built-in scratchpads use those.",
  ),
  key: customScratchpadKeySchema,
  title: scratchpadTitleSchema,
  purpose: scratchpadPurposeSchema.optional(),
  body: scratchpadBodySchema.optional(),
  links: linkInputsSchema.optional(),
  pinned: z.boolean().optional(),
  ...actorSessionInputShape,
});

export type CreateScratchpadInput = z.input<typeof createScratchpadInputSchema>;

export const createScratchpadOutputSchema = z.strictObject({
  scratchpad: scratchpadSchema,
  created: z.boolean(),
});

export type CreateScratchpadOutput = z.infer<typeof createScratchpadOutputSchema>;

export const getScratchpadInputSchema = z.strictObject({
  id: idSchema,
  padRef: scratchpadRefSchema,
});

export type GetScratchpadInput = z.input<typeof getScratchpadInputSchema>;

export const getScratchpadOutputSchema = z.strictObject({
  scratchpad: scratchpadSchema,
  view: scratchpadViewSchema.nullable(),
});

export type GetScratchpadOutput = z.infer<typeof getScratchpadOutputSchema>;

export const updateScratchpadInputSchema = z
  .strictObject({
    id: idSchema,
    padRef: scratchpadRefSchema,
    expectedRevision: scratchpadRevisionSchema,
    title: scratchpadTitleSchema.optional(),
    purpose: scratchpadPurposeSchema.nullable().optional(),
    body: scratchpadBodySchema.nullable().optional(),
    links: linkInputsSchema.optional(),
    ...actorSessionInputShape,
  })
  .refine(
    (input) =>
      [input.title, input.purpose, input.body, input.links].some((value) => value !== undefined),
    "Provide a title, purpose, body or links.",
  );

export type UpdateScratchpadInput = z.input<typeof updateScratchpadInputSchema>;

export const scratchpadChangeOutputSchema = z.strictObject({
  scratchpad: scratchpadSchema,
  changed: z.boolean(),
});

export type ScratchpadChangeOutput = z.infer<typeof scratchpadChangeOutputSchema>;

export const pinScratchpadInputSchema = z.strictObject({
  id: idSchema,
  padRef: scratchpadRefSchema,
  pinned: z.boolean(),
  position: z.int().min(1).max(MAX_PINNED_SCRATCHPADS).optional(),
  ...actorSessionInputShape,
});

export type PinScratchpadInput = z.input<typeof pinScratchpadInputSchema>;

export const archiveScratchpadInputSchema = z.strictObject({
  id: idSchema,
  padRef: scratchpadRefSchema,
  expectedRevision: scratchpadRevisionSchema,
  ...actorSessionInputShape,
});

export type ArchiveScratchpadInput = z.input<typeof archiveScratchpadInputSchema>;

export const scratchpadNoteSchema = z.strictObject({
  id: idSchema,
  projectId: idSchema,
  scratchpadId: idSchema,
  seq: decimalStringSchema,
  text: scratchpadNoteTextSchema,
  links: linksSchema,
  actor: actorSchema,
  actorSessionId: idSchema.nullable(),
  createdAt: timestampSchema,
});

export type ScratchpadNote = z.infer<typeof scratchpadNoteSchema>;

export const scratchpadNotePageSchema = pageSchema(scratchpadNoteSchema);

export type ScratchpadNotePage = z.infer<typeof scratchpadNotePageSchema>;

export const listScratchpadNotesInputSchema = z.strictObject({
  id: idSchema,
  padRef: scratchpadRefSchema,
  ...paginationInputShape,
});

export type ListScratchpadNotesInput = z.input<typeof listScratchpadNotesInputSchema>;

export const appendScratchpadNoteInputSchema = z.strictObject({
  id: idSchema,
  padRef: scratchpadRefSchema,
  noteId: idSchema,
  text: scratchpadNoteTextSchema,
  links: linkInputsSchema.optional(),
  ...actorSessionInputShape,
});

export type AppendScratchpadNoteInput = z.input<typeof appendScratchpadNoteInputSchema>;

export const appendScratchpadNoteOutputSchema = z.strictObject({
  note: scratchpadNoteSchema,
  created: z.boolean(),
});

export type AppendScratchpadNoteOutput = z.infer<typeof appendScratchpadNoteOutputSchema>;

export const SCRATCHPAD_REVISION_CHANGES = ["created", "edited", "archived"] as const;

export const scratchpadRevisionEntrySchema = z.strictObject({
  scratchpadId: idSchema,
  revision: scratchpadRevisionSchema,
  change: z.enum(SCRATCHPAD_REVISION_CHANGES),
  title: scratchpadTitleSchema,
  purpose: scratchpadPurposeSchema.nullable(),
  body: scratchpadBodySchema.nullable(),
  links: linksSchema,
  actor: actorSchema,
  actorSessionId: idSchema.nullable(),
  createdAt: timestampSchema,
});

export type ScratchpadRevisionEntry = z.infer<typeof scratchpadRevisionEntrySchema>;

export const scratchpadRevisionPageSchema = pageSchema(scratchpadRevisionEntrySchema);

export type ScratchpadRevisionPage = z.infer<typeof scratchpadRevisionPageSchema>;

export const listScratchpadRevisionsInputSchema = z.strictObject({
  id: idSchema,
  padRef: scratchpadRefSchema,
  ...paginationInputShape,
});

export type ListScratchpadRevisionsInput = z.input<typeof listScratchpadRevisionsInputSchema>;

export const getProjectBriefingInputSchema = z.strictObject({
  id: idSchema,
});

export type GetProjectBriefingInput = z.input<typeof getProjectBriefingInputSchema>;

const briefingEntry = <T extends z.ZodType>(view: T) =>
  z.strictObject({ scratchpad: scratchpadSchema, view });

export const projectBriefingSchema = z.strictObject({
  projectId: idSchema,
  asOf: timestampSchema,
  projectPlan: briefingEntry(projectPlanViewSchema),
  activeThreads: briefingEntry(activeThreadsViewSchema),
  issuesBacklog: briefingEntry(issuesBacklogViewSchema),
  pinned: boundedListSchema(scratchpadSchema, MAX_PINNED_SCRATCHPADS),
});

export type ProjectBriefing = z.infer<typeof projectBriefingSchema>;
