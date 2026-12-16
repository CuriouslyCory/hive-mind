import { readFileSync } from "node:fs";
import { type AnyContractRouter, isContractProcedure } from "@orpc/contract";
import { describe, expect, it } from "vitest";
import type { z } from "zod";
import {
  type ActiveSession,
  activeThreadsViewSchema,
  apiContract,
  appendScratchpadNoteInputSchema,
  archiveScratchpadInputSchema,
  BUILT_IN_SCRATCHPAD_KEYS,
  BUILT_IN_SCRATCHPADS,
  cliEnvelopeSchema,
  cliErrorEnvelopeSchema,
  createScratchpadInputSchema,
  getScratchpadOutputSchema,
  isEvidenceUrl,
  MAX_ACTIVE_THREADS,
  MAX_DECISION_TEXT_LENGTH,
  MAX_DECLARED_SCOPES_PER_SESSION,
  MAX_HANDOFFS,
  MAX_MANAGEMENT_BODY_BYTES,
  MAX_MARKDOWN_BYTES,
  MAX_PAGE_LIMIT,
  MAX_PINNED_SCRATCHPADS,
  MAX_PLAN_TITLE_LENGTH,
  MAX_PROJECT_PLAN_DECISIONS,
  MAX_PROJECT_PLAN_ITEMS,
  MAX_SCOPE_VALUE_BYTES,
  MAX_SCRATCHPAD_BODY_BYTES,
  MAX_SCRATCHPAD_KEY_LENGTH,
  MAX_SCRATCHPAD_LINK_URL_LENGTH,
  MAX_SCRATCHPAD_LINKS,
  MAX_SCRATCHPAD_NOTE_BYTES,
  MAX_SCRATCHPAD_PURPOSE_LENGTH,
  MAX_SCRATCHPAD_TITLE_LENGTH,
  MAX_SESSION_INTENT_LENGTH,
  MAX_TASK_TITLE_LENGTH,
  MAX_THREAD_CLAIMS,
  pinScratchpadInputSchema,
  projectBriefingSchema,
  type Scratchpad,
  type ScratchpadSummary,
  scratchpadNotePageSchema,
  scratchpadPageSchema,
  scratchpadRefSchema,
  scratchpadRevisionPageSchema,
  updateScratchpadInputSchema,
  utf8ByteLength,
} from "../src/index.ts";

function fixture(name: string): unknown {
  return JSON.parse(readFileSync(new URL(`./fixtures/v1/${name}`, import.meta.url), "utf8"));
}

function accepts(schema: z.ZodType, value: unknown): boolean {
  return schema.safeParse(value).success;
}

function jsonBytes(value: unknown): number {
  return utf8ByteLength(JSON.stringify(value));
}

const PROJECT_ID = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
const SESSION_ID = "3c4d5e6f-7a8b-4c9d-8e0f-1a2b3c4d5e6f";
const UUID = "6f1d2c3b-4a59-4e8f-9a0b-1c2d3e4f5a6b";
const WIDE = "€";
const QUOTE = '"';
const CLI_MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

const SCRATCHPAD_RESPONSE_FIXTURES: Record<string, readonly string[]> = {
  listScratchpads: ["scratchpad-page.json"],
  createScratchpad: ["create-scratchpad.json"],
  getScratchpad: ["scratchpad.json", "scratchpad.active-threads.json"],
  updateScratchpad: ["scratchpad-change.json"],
  pinScratchpad: ["scratchpad-change.json"],
  archiveScratchpad: ["scratchpad-change.json"],
  listScratchpadNotes: ["scratchpad-note-page.json"],
  appendScratchpadNote: ["append-scratchpad-note.json"],
  listScratchpadRevisions: ["scratchpad-revision-page.json"],
  getProjectBriefing: ["project-briefing.json"],
};

function outputSchemas(router: AnyContractRouter): Map<string, z.ZodType> {
  const schemas = new Map<string, z.ZodType>();
  for (const child of Object.values(router)) {
    if (isContractProcedure(child)) {
      const { route, outputSchema } = child["~orpc"];
      if (route.operationId) schemas.set(route.operationId, outputSchema as z.ZodType);
    } else {
      for (const [id, schema] of outputSchemas(child as AnyContractRouter)) schemas.set(id, schema);
    }
  }
  return schemas;
}

describe("scratchpad routes", () => {
  const routes = fixture("routes.scratchpad.json") as Array<{
    procedure: string;
    operationId: string;
    path: string;
  }>;

  it("live under /projects/{id}/scratchpads, plus the Project briefing", () => {
    for (const route of routes) {
      expect(route.path).toMatch(/^\/projects\/\{id\}\/(?:scratchpads|briefing$)/);
    }
    expect(routes.map((route) => route.operationId)).toContain("getProjectBriefing");
  });

  it("have a response fixture each", () => {
    expect(Object.keys(SCRATCHPAD_RESPONSE_FIXTURES).sort()).toEqual(
      routes.map((route) => route.operationId).sort(),
    );
  });

  const schemas = outputSchemas(apiContract);
  it.each(
    Object.entries(SCRATCHPAD_RESPONSE_FIXTURES).flatMap(([operationId, names]) =>
      names.map((name) => [operationId, name] as const),
    ),
  )("%s parses %s unchanged", (operationId, name) => {
    const value = fixture(name);
    expect(schemas.get(operationId)?.parse(value)).toEqual(value);
  });
});

describe("scratchpad response fixtures", () => {
  it("show the built-ins first with fixed titles, then pinned custom pads", () => {
    const page = fixture("scratchpad-page.json") as { items: ScratchpadSummary[] };
    expect(page.items.map((item) => item.key)).toEqual([...BUILT_IN_SCRATCHPAD_KEYS, "release"]);
    for (const key of BUILT_IN_SCRATCHPAD_KEYS) {
      const item = page.items.find((candidate) => candidate.key === key);
      expect(item).toMatchObject({
        kind: BUILT_IN_SCRATCHPADS[key].kind,
        title: BUILT_IN_SCRATCHPADS[key].title,
        pinned: true,
        pinnedPosition: null,
      });
    }
  });

  it("brief the Project plan, live work and pinned pads in one response", () => {
    const briefing = projectBriefingSchema.parse(fixture("project-briefing.json"));
    expect(briefing.projectPlan.scratchpad.key).toBe("project-plan");
    expect(briefing.activeThreads.view.threads.items[0]?.sessions[0]?.claims.items).toHaveLength(1);
    expect(briefing.issuesBacklog.view.available).toBe(false);
    expect(briefing.pinned.items.map((item) => item.key)).toEqual(["release"]);
  });
});

describe("scratchpad CLI envelopes", () => {
  const data = (name: string) => (fixture(name) as { data: unknown }).data;

  it.each([
    ["cli.pad-create.json", "pad create", "create-scratchpad.json"],
    ["cli.pad-edit.json", "pad edit", "scratchpad-change.json"],
    ["cli.pad-note.json", "pad note", "append-scratchpad-note.json"],
    ["cli.briefing.json", "briefing", "project-briefing.json"],
  ])("%s carries the API response as data", (name, command, response) => {
    expect(fixture(name)).toMatchObject({ schemaVersion: 1, command, ok: true });
    expect(data(name)).toEqual(fixture(response));
  });

  it("pins pad show as the scratchpad, its view and a page of notes", () => {
    const envelope = cliEnvelopeSchema(
      getScratchpadOutputSchema.extend({ notes: scratchpadNotePageSchema }),
    );
    const value = fixture("cli.pad-show.json");
    expect(envelope.parse(value)).toEqual(value);
    const { notes, ...rest } = data("cli.pad-show.json") as { notes: unknown };
    expect(rest).toEqual(fixture("scratchpad.json"));
    expect(notes).toEqual(fixture("scratchpad-note-page.json"));
  });

  it("reports a stale edit as CONFLICT with the current revision and the reread command", () => {
    const value = fixture("cli.error.pad-stale-revision.json") as {
      error: { code: string; message: string };
    };
    expect(cliErrorEnvelopeSchema.parse(value)).toEqual(value);
    expect(value).toMatchObject({ command: "pad edit", ok: false, error: { code: "CONFLICT" } });
    expect(value.error.message).toContain("hivemind pad show release");
    expect(value.error.message).toContain("expected revision 3");
  });
});

describe("scratchpad inputs", () => {
  const create = { id: PROJECT_ID, scratchpadId: UUID, key: "release", title: "Release" };

  it("take lowercase hyphenated keys and refuse built-in ones for custom pads", () => {
    for (const key of ["release", "q4-roadmap", "a".repeat(MAX_SCRATCHPAD_KEY_LENGTH)]) {
      expect(accepts(createScratchpadInputSchema, { ...create, key })).toBe(true);
    }
    for (const key of [
      "Release",
      "-release",
      "release-",
      "re--lease",
      "4q",
      "a".repeat(MAX_SCRATCHPAD_KEY_LENGTH + 1),
      "deadbeef-0000-0000-0000-000000000000",
      ...BUILT_IN_SCRATCHPAD_KEYS,
    ]) {
      expect(accepts(createScratchpadInputSchema, { ...create, key })).toBe(false);
    }
  });

  it("refuse a version 5 creation id, the kind built-in scratchpads use", () => {
    const scratchpadId = "8f6a2b4e-0d3c-5e71-9a5b-2c1d7e9f3a60";
    expect(accepts(createScratchpadInputSchema, { ...create, scratchpadId })).toBe(false);
  });

  it("address a pad by its id or its key", () => {
    expect(scratchpadRefSchema.parse(UUID.toUpperCase())).toBe(UUID);
    expect(accepts(scratchpadRefSchema, "project-plan")).toBe(true);
    expect(accepts(scratchpadRefSchema, "Project Plan")).toBe(false);
    expect(accepts(scratchpadRefSchema, "deadbeef-0000-0000-0000-000000000000")).toBe(false);
  });

  it("require an expected revision to replace or archive, and something to change", () => {
    const ref = { id: PROJECT_ID, padRef: "release" };
    expect(accepts(updateScratchpadInputSchema, { ...ref, body: "x" })).toBe(false);
    expect(accepts(updateScratchpadInputSchema, { ...ref, expectedRevision: 1 })).toBe(false);
    expect(accepts(updateScratchpadInputSchema, { ...ref, expectedRevision: 1, body: null })).toBe(
      true,
    );
    expect(accepts(updateScratchpadInputSchema, { ...ref, expectedRevision: -1, body: "x" })).toBe(
      false,
    );
    expect(accepts(archiveScratchpadInputSchema, ref)).toBe(false);
    expect(accepts(archiveScratchpadInputSchema, { ...ref, expectedRevision: 3 })).toBe(true);
    expect(accepts(pinScratchpadInputSchema, { ...ref, pinned: true, position: 1 })).toBe(true);
    expect(
      accepts(pinScratchpadInputSchema, {
        ...ref,
        pinned: true,
        position: MAX_PINNED_SCRATCHPADS + 1,
      }),
    ).toBe(false);
  });

  it("link evidence only by http(s) URLs of printable ASCII without credentials", () => {
    for (const url of [
      "https://github.com/CuriouslyCory/hive-mind/issues/57",
      "http://localhost:3000/a%20b",
    ]) {
      expect(isEvidenceUrl(url)).toBe(true);
    }
    for (const url of [
      "javascript:alert(1)",
      "file:///etc/passwd",
      "https://user:pass@example.com/",
      "https://example.com/a b",
      "https://example.com/é",
      "ftp://example.com/",
      "/relative",
    ]) {
      expect(isEvidenceUrl(url)).toBe(false);
    }
    const note = { id: PROJECT_ID, padRef: "release", noteId: UUID, text: "Evidence" };
    const links = (count: number) =>
      Array.from({ length: count }, () => ({ kind: "url", url: "https://example.com/" }));
    expect(
      accepts(appendScratchpadNoteInputSchema, { ...note, links: links(MAX_SCRATCHPAD_LINKS) }),
    ).toBe(true);
    expect(
      accepts(appendScratchpadNoteInputSchema, { ...note, links: links(MAX_SCRATCHPAD_LINKS + 1) }),
    ).toBe(false);
    expect(
      accepts(appendScratchpadNoteInputSchema, {
        ...note,
        links: [{ kind: "plan", planId: UUID, planKey: "PLAN-1" }],
      }),
    ).toBe(false);
  });

  it("bound bodies and notes in UTF-8 bytes", () => {
    const fits = WIDE.repeat(Math.floor(MAX_SCRATCHPAD_BODY_BYTES / 3));
    expect(accepts(createScratchpadInputSchema, { ...create, body: fits })).toBe(true);
    expect(accepts(createScratchpadInputSchema, { ...create, body: `${fits}xxx` })).toBe(false);
    const note = { id: PROJECT_ID, padRef: "release", noteId: UUID };
    expect(
      accepts(appendScratchpadNoteInputSchema, {
        ...note,
        text: "a".repeat(MAX_SCRATCHPAD_NOTE_BYTES),
      }),
    ).toBe(true);
    expect(
      accepts(appendScratchpadNoteInputSchema, {
        ...note,
        text: "a".repeat(MAX_SCRATCHPAD_NOTE_BYTES + 1),
      }),
    ).toBe(false);
  });
});

describe("scratchpad request sizes", () => {
  const links = Array.from({ length: MAX_SCRATCHPAD_LINKS }, () => ({
    kind: "url",
    url: `https://example.com/${"a".repeat(MAX_SCRATCHPAD_LINK_URL_LENGTH - 20)}`,
  }));

  it("fit the largest field-valid bodies without JSON escapes in 16 KiB", () => {
    const fields = {
      title: WIDE.repeat(MAX_SCRATCHPAD_TITLE_LENGTH),
      purpose: WIDE.repeat(MAX_SCRATCHPAD_PURPOSE_LENGTH),
      body: WIDE.repeat(Math.floor(MAX_SCRATCHPAD_BODY_BYTES / 3)),
      links,
      sessionId: SESSION_ID,
    };
    const bodies: Array<[z.ZodType, Record<string, unknown>, Record<string, unknown>]> = [
      [
        createScratchpadInputSchema,
        { id: PROJECT_ID },
        {
          scratchpadId: UUID,
          key: "a".repeat(MAX_SCRATCHPAD_KEY_LENGTH),
          ...fields,
          pinned: true,
        },
      ],
      [
        updateScratchpadInputSchema,
        { id: PROJECT_ID, padRef: "a".repeat(MAX_SCRATCHPAD_KEY_LENGTH) },
        { expectedRevision: 2_147_483_647, ...fields },
      ],
      [
        appendScratchpadNoteInputSchema,
        { id: PROJECT_ID, padRef: UUID },
        {
          noteId: UUID,
          text: WIDE.repeat(Math.floor(MAX_SCRATCHPAD_NOTE_BYTES / 3)),
          links,
          sessionId: SESSION_ID,
        },
      ],
    ];
    for (const [schema, path, body] of bodies) {
      expect(schema.safeParse({ ...path, ...body }).error).toBeUndefined();
      expect(jsonBytes(body)).toBeLessThan(MAX_MANAGEMENT_BODY_BYTES);
    }
  });
});

describe("scratchpad response sizes", () => {
  const full = <T>(item: T, count: number) => Array.from({ length: count }, () => item);
  const briefing = fixture("project-briefing.json") as {
    projectPlan: { scratchpad: Scratchpad; view: Record<string, { items: unknown[] }> };
    activeThreads: {
      view: { threads: { items: Array<{ sessions: ActiveSession[] }> }; handoffs: { items: [] } };
    };
    pinned: { items: Scratchpad[] };
  };
  const release = briefing.pinned.items[0] as Scratchpad;
  const maximalPad: Scratchpad = {
    ...release,
    key: "a".repeat(MAX_SCRATCHPAD_KEY_LENGTH),
    title: WIDE.repeat(MAX_SCRATCHPAD_TITLE_LENGTH),
    purpose: QUOTE.repeat(MAX_SCRATCHPAD_PURPOSE_LENGTH),
    body: QUOTE.repeat(MAX_SCRATCHPAD_BODY_BYTES),
    links: full(
      {
        kind: "url",
        url: `https://example.com/${"a".repeat(MAX_SCRATCHPAD_LINK_URL_LENGTH - 20)}`,
      },
      MAX_SCRATCHPAD_LINKS,
    ),
  };
  const { body: _body, links: _links, ...maximalSummary } = maximalPad;
  const activeSession = briefing.activeThreads.view.threads.items[0]?.sessions[0] as ActiveSession;
  const maximalSession = {
    ...activeSession.session,
    intent: QUOTE.repeat(MAX_SESSION_INTENT_LENGTH),
    hostname: QUOTE.repeat(255),
    gitBranch: QUOTE.repeat(255),
  };
  const claim = activeSession.claims.items[0] as ActiveSession["claims"]["items"][number];
  const maximalTask = {
    ...claim,
    title: QUOTE.repeat(MAX_TASK_TITLE_LENGTH),
    status: "blocked" as const,
    blockedReason: QUOTE.repeat(MAX_MARKDOWN_BYTES),
  };
  const scope = activeSession.declaredScopes[0] as ActiveSession["declaredScopes"][number];
  const maximalActive: ActiveSession = {
    session: maximalSession,
    claims: { items: full(maximalTask, MAX_THREAD_CLAIMS), complete: false },
    declaredScopes: full(
      { ...scope, value: QUOTE.repeat(MAX_SCOPE_VALUE_BYTES) },
      MAX_DECLARED_SCOPES_PER_SESSION,
    ),
    touchedScopeCount: 1_000_000,
  };
  const threads = {
    items: full(
      { groupBy: "session", groupId: SESSION_ID, sessions: [maximalActive] },
      MAX_ACTIVE_THREADS,
    ),
    complete: false,
  };
  const activeView = {
    ...briefing.activeThreads.view,
    threads,
    handoffs: { items: full(maximalSession, MAX_HANDOFFS), complete: false },
  };
  const planView = briefing.projectPlan.view as Record<string, unknown> & {
    plans: { items: Array<Record<string, unknown>> };
    decisions: { items: Array<Record<string, unknown>> };
  };
  const maximalPlanView = {
    ...planView,
    plans: {
      items: full(
        { ...planView.plans.items[0], title: QUOTE.repeat(MAX_PLAN_TITLE_LENGTH) },
        MAX_PROJECT_PLAN_ITEMS,
      ),
      complete: false,
    },
    blockers: { items: full(maximalTask, MAX_PROJECT_PLAN_ITEMS), complete: false },
    decisions: {
      items: full(
        { ...planView.decisions.items[0], text: QUOTE.repeat(MAX_DECISION_TEXT_LENGTH) },
        MAX_PROJECT_PLAN_DECISIONS,
      ),
      complete: false,
    },
  };

  it("refuse more Sessions across threads than one view holds", () => {
    expect(accepts(activeThreadsViewSchema, activeView)).toBe(true);
    const crowded = {
      ...activeView,
      threads: {
        items: [
          { groupBy: "session", groupId: SESSION_ID, sessions: [maximalActive, maximalActive] },
          ...threads.items.slice(1),
        ],
        complete: false,
      },
    };
    expect(accepts(activeThreadsViewSchema, crowded)).toBe(false);
  });

  it.each([
    [
      "scratchpad page",
      scratchpadPageSchema,
      { items: full(maximalSummary, MAX_PAGE_LIMIT), nextCursor: "c".repeat(512) },
    ],
    [
      "note page",
      scratchpadNotePageSchema,
      {
        items: full(
          {
            ...(fixture("scratchpad-note-page.json") as { items: object[] }).items[0],
            text: QUOTE.repeat(MAX_SCRATCHPAD_NOTE_BYTES),
            links: maximalPad.links,
          },
          MAX_PAGE_LIMIT,
        ),
        nextCursor: "c".repeat(512),
      },
    ],
    [
      "revision page",
      scratchpadRevisionPageSchema,
      {
        items: full(
          {
            ...(fixture("scratchpad-revision-page.json") as { items: object[] }).items[0],
            title: maximalPad.title,
            purpose: maximalPad.purpose,
            body: maximalPad.body,
            links: maximalPad.links,
          },
          MAX_PAGE_LIMIT,
        ),
        nextCursor: "c".repeat(512),
      },
    ],
    ["active threads", getScratchpadOutputSchema, { scratchpad: maximalPad, view: activeView }],
    [
      "Project briefing",
      projectBriefingSchema,
      {
        ...briefing,
        projectPlan: { scratchpad: maximalPad, view: maximalPlanView },
        activeThreads: { ...briefing.activeThreads, view: activeView },
        pinned: { items: full(maximalPad, MAX_PINNED_SCRATCHPADS), complete: false },
      },
    ],
  ] as const)("a maximal %s fits the CLI's 4 MiB limit", (_name, schema, value) => {
    expect(schema.safeParse(value).error).toBeUndefined();
    expect(jsonBytes(value)).toBeLessThan(CLI_MAX_RESPONSE_BYTES);
  });
});
