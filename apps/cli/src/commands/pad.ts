import {
  BUILT_IN_SCRATCHPAD_KEYS,
  customScratchpadKeySchema,
  isEvidenceUrl,
  MAX_PINNED_SCRATCHPADS,
  MAX_SCRATCHPAD_BODY_BYTES,
  MAX_SCRATCHPAD_LINKS,
  MAX_SCRATCHPAD_NOTE_BYTES,
  MAX_SCRATCHPAD_REVISION,
  type ScratchpadLinkInput,
  scratchpadPurposeSchema,
  scratchpadRefSchema,
  scratchpadTitleSchema,
} from "@hivemind/contract";
import {
  type ApiActiveThreadsView,
  type ApiProjectBriefing,
  type ApiProjectPlanView,
  type ApiScratchpad,
  type ApiScratchpadLink,
  type ApiScratchpadNote,
  type ApiScratchpadRevision,
  type ApiScratchpadSummary,
  lenientSchemas,
} from "../client.ts";
import type { CommandContext, CommandDefinition, OptionSpec } from "../command.ts";
import { usageError } from "../errors.ts";
import { readTextFlags } from "../text-input.ts";
import { backlogLines } from "./backlog.ts";
import {
  CURSOR_OPTION,
  createWithRecovery,
  creationId,
  firstLine,
  idOption,
  LIMIT_OPTION,
  optionalSessionOf,
  PROJECT_OPTION,
  pageLines,
  pageOf,
  planLine,
  planRefOf,
  projectOf,
  requireUuid,
  SESSION_OPTION,
  sessionLine,
  stringOption,
  taskLine,
  usageSessionOf,
} from "./coordination.ts";

const PAD_ARG = {
  name: "pad",
  description: "Scratchpad key (release, project-plan) or id",
  required: true,
} as const;

const ATTRIBUTION_OPTION = {
  ...SESSION_OPTION,
  description: "Attribute the change to this Session (default: HIVEMIND_SESSION, if set)",
} as const satisfies OptionSpec;

const EXPECTED_REVISION_OPTION = {
  type: "string",
  valueName: "n",
  description: "The revision you last read (required; see 'hivemind pad show')",
} as const satisfies OptionSpec;

const LINKS_OPTION = {
  type: "string",
  valueName: "links",
  description: `Space-separated, at most ${MAX_SCRATCHPAD_LINKS}: plan:PLAN-3, task:<id>, session:<id>, or an http(s) URL`,
} as const satisfies OptionSpec;

const BODY_OPTIONS = {
  body: { type: "string", valueName: "markdown", description: "Body (at most 8 KiB)" },
  "body-file": {
    type: "string",
    valueName: "path",
    description: "Read the body from a file, or from stdin with -",
  },
} as const satisfies Record<string, OptionSpec>;

function padRefOf(value: string): string {
  const parsed = scratchpadRefSchema.safeParse(value);
  if (!parsed.success) {
    throw usageError(
      "<pad> must be a scratchpad key such as release, or a scratchpad id (a uuid).",
    );
  }
  return parsed.data;
}

function titleOf(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  if (!scratchpadTitleSchema.safeParse(value).success) {
    throw usageError("--title must be 1 to 120 characters, without control characters.");
  }
  return value;
}

function purposeOf(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  if (!scratchpadPurposeSchema.safeParse(value).success) {
    throw usageError("--purpose must be 1 to 280 characters, without control characters.");
  }
  return value;
}

function expectedRevisionOf(context: CommandContext): number {
  const value = stringOption(context, "expected-revision");
  if (value === undefined) {
    throw usageError(
      "--expected-revision is required: the revision you last read.",
      "Read it with 'hivemind pad show <pad>' and pass its revision.",
    );
  }
  const revision = /^(?:0|[1-9][0-9]{0,9})$/.test(value) ? Number(value) : Number.NaN;
  if (!(revision >= 0 && revision <= MAX_SCRATCHPAD_REVISION)) {
    throw usageError("--expected-revision must be a whole number of 0 or more.");
  }
  return revision;
}

const LINK_KINDS = ["plan", "task", "session"] as const;

function linkOf(token: string): ScratchpadLinkInput {
  const separator = token.indexOf(":");
  const kind = separator === -1 ? "" : token.slice(0, separator);
  const value = token.slice(separator + 1);
  if (kind === "plan") return { kind: "plan", planRef: planRefOf(value) };
  if (kind === "task") return { kind: "task", taskId: requireUuid(value, "A task: link") };
  if (kind === "session") {
    return { kind: "session", sessionId: requireUuid(value, "A session: link") };
  }
  if (isEvidenceUrl(token) && token.length <= 512) return { kind: "url", url: token };
  throw usageError(
    `--links: '${token}' is not a link.`,
    `Use ${LINK_KINDS.map((name) => `${name}:<ref>`).join(", ")}, or an http(s) URL of printable ASCII without credentials.`,
  );
}

function linksOf(context: CommandContext): ScratchpadLinkInput[] | undefined {
  const value = stringOption(context, "links");
  if (value === undefined) return undefined;
  const tokens = value.split(/\s+/).filter((token) => token !== "");
  if (tokens.length === 0) throw usageError("--links is empty; use --clear-links to remove links.");
  if (tokens.length > MAX_SCRATCHPAD_LINKS) {
    throw usageError(`--links takes at most ${MAX_SCRATCHPAD_LINKS} links.`);
  }
  return tokens.map(linkOf);
}

function linkText(link: ApiScratchpadLink): string {
  const fields = link as Record<string, unknown>;
  switch (link.kind) {
    case "plan":
      return String(fields.planKey);
    case "task":
      return `task ${String(fields.taskId)}`;
    case "session":
      return `session ${String(fields.sessionId)}`;
    case "url":
      return String(fields.url);
    default:
      return link.kind;
  }
}

function pinText(pad: ApiScratchpadSummary): string {
  if (pad.archivedAt !== null) return `archived ${pad.archivedAt}`;
  if (pad.kind !== "custom") return "built-in";
  return pad.pinnedPosition === null ? "unpinned" : `pinned ${pad.pinnedPosition}`;
}

function padLine(pad: ApiScratchpadSummary): string {
  return `${pad.key}  ${pinText(pad)}  rev ${pad.revision}  ${pad.title}`;
}

function more(complete: boolean, where: string): string[] {
  return complete ? [] : [`  (more: ${where})`];
}

function padLines(pad: ApiScratchpad): string[] {
  const lines = [
    `${pad.key}  ${pad.title}`,
    `id ${pad.id}  kind ${pad.kind}  revision ${pad.revision}  ${pinText(pad)}${pad.writable ? "" : "  read-only"}`,
  ];
  if (pad.purpose !== null) lines.push(`Purpose: ${pad.purpose}`);
  if (pad.links.length > 0) lines.push(`Links: ${pad.links.map(linkText).join(", ")}`);
  if (pad.body !== null) lines.push("", ...pad.body.replace(/\n$/, "").split("\n"));
  return lines;
}

function activeThreadsLines(view: ApiActiveThreadsView): string[] {
  const lines = [`Active threads at ${view.asOf}:`];
  const entries = view.threads.items.flatMap((thread) => thread.sessions);
  if (entries.length === 0) lines.push("  No live Sessions.");
  for (const entry of entries) {
    const { session } = entry;
    const focus = [
      session.attachedPlanKey,
      session.attachedTaskId && `task ${session.attachedTaskId}`,
    ]
      .filter(Boolean)
      .join(" / ");
    lines.push(`  ${sessionLine(session)}`);
    lines.push(
      `    focus ${focus || "none"}; ${entry.claims.items.length}${entry.claims.complete ? "" : "+"} claims; ${entry.touchedScopeCount} touched paths; declared: ${entry.declaredScopes.map((scope) => scope.value).join(", ") || "none"}`,
    );
    if (session.checkpoint)
      lines.push(`    Checkpoint ${session.checkpointAt}: ${session.checkpoint}`);
    for (const task of entry.claims.items) lines.push(`    claim: ${taskLine(task)}`);
  }
  lines.push(...more(view.threads.complete, "hivemind session list --status live"));
  lines.push("", "Recent handoffs:");
  if (view.handoffs.items.length === 0) lines.push("  None.");
  for (const session of view.handoffs.items) {
    lines.push(`  ${sessionLine(session)}`);
    if (session.checkpoint)
      lines.push(`    Checkpoint ${session.checkpointAt}: ${session.checkpoint}`);
    if (session.summary) lines.push(`    ${firstLine(session.summary)}`);
  }
  lines.push(...more(view.handoffs.complete, "hivemind session list --status terminal"));
  return lines;
}

function projectPlanLines(view: ApiProjectPlanView): string[] {
  const lines = ["Plans:"];
  if (view.plans.items.length === 0) lines.push("  None active, paused or in draft.");
  lines.push(...view.plans.items.map((plan) => `  ${planLine(plan)}`));
  lines.push(...more(view.plans.complete, "hivemind plan list"));
  lines.push("", "Blockers:");
  if (view.blockers.items.length === 0) lines.push("  None.");
  lines.push(...view.blockers.items.map((task) => `  ${taskLine(task)}`));
  lines.push(...more(view.blockers.complete, "hivemind plan show <plan> --task-status blocked"));
  lines.push("", "Decisions:");
  if (view.decisions.items.length === 0) lines.push("  None.");
  for (const decision of view.decisions.items) {
    lines.push(`  ${decision.createdAt}  ${decision.planKey}  ${firstLine(decision.text)}`);
  }
  lines.push(...more(view.decisions.complete, "hivemind plan log <plan>"));
  return lines;
}

function viewLines(view: { kind: string } | null): string[] {
  if (view === null) return [];
  const active = lenientSchemas.activeThreadsView.safeParse(view);
  if (active.success) return activeThreadsLines(active.data);
  const plan = lenientSchemas.projectPlanView.safeParse(view);
  if (plan.success) return projectPlanLines(plan.data);
  if (view.kind === "issues_backlog") return backlogLines(view);
  return [`This CLI cannot show a ${view.kind} view; --json includes it.`];
}

function noteLine(note: ApiScratchpadNote): string {
  const session = note.actorSessionId ? `  Session ${note.actorSessionId}` : "";
  const links = note.links.length > 0 ? `  [${note.links.map(linkText).join(", ")}]` : "";
  return `${note.createdAt}  #${note.seq}${session}  ${firstLine(note.text)}${links}`;
}

function revisionLine(revision: ApiScratchpadRevision): string {
  const session = revision.actorSessionId ? `  Session ${revision.actorSessionId}` : "";
  return `rev ${revision.revision}  ${revision.change}  ${revision.createdAt}${session}  ${revision.title}`;
}

export const padList: CommandDefinition = {
  name: "pad list",
  summary: "List a Project's scratchpads: built-ins, then pinned, then the rest",
  description: [
    `Every Project has the built-ins ${BUILT_IN_SCRATCHPAD_KEYS.join(", ")}. Custom`,
    "scratchpads follow, pinned ones first by position, then the rest by key.",
    "--archived lists archived scratchpads instead, by key.",
  ].join("\n"),
  options: {
    archived: { type: "boolean", description: "List archived scratchpads instead" },
    limit: LIMIT_OPTION,
    cursor: CURSOR_OPTION,
    project: PROJECT_OPTION,
  },
  examples: ["hivemind pad list", "hivemind pad list --archived --json"],
  async run(context) {
    const state = context.options.archived === true ? "archived" : "open";
    const input = { ...pageOf(context), state } as const;
    const projectId = await projectOf(context);
    const page = await (await context.api()).listScratchpads(projectId, input);
    return {
      data: page,
      human: pageLines(page, padLine, state === "open" ? "No scratchpads." : "None archived."),
    };
  },
};

export const padShow: CommandDefinition = {
  name: "pad show",
  summary: "Show a scratchpad, its live view and one page of its notes",
  description: [
    "Prints the scratchpad's title, revision, links and body. active-threads",
    "and project-plan add a view derived when read: live Sessions and recent",
    "handoffs, or the current Plans, blockers and decisions. Notes follow,",
    "newest first; page them with --cursor. Pass the revision shown here to",
    "'pad edit' and 'pad archive' as --expected-revision.",
  ].join("\n"),
  args: [PAD_ARG],
  options: { limit: LIMIT_OPTION, cursor: CURSOR_OPTION, project: PROJECT_OPTION },
  examples: ["hivemind pad show project-plan", "hivemind pad show release --json"],
  async run(context) {
    const padRef = padRefOf(context.args[0] as string);
    const page = pageOf(context);
    const projectId = await projectOf(context);
    const api = await context.api();
    const { scratchpad, view } = await api.getScratchpad(projectId, padRef);
    const notes = await api.listScratchpadNotes(projectId, padRef, page);
    const viewText = viewLines(view);
    return {
      data: { scratchpad, view, notes },
      human: [
        ...padLines(scratchpad),
        ...(viewText.length > 0 ? ["", ...viewText] : []),
        "",
        "Notes:",
        ...pageLines(notes, noteLine, "None."),
      ],
    };
  },
};

export const padCreate: CommandDefinition = {
  name: "pad create",
  summary: "Create a custom scratchpad",
  description: [
    "Creates a scratchpad with a key (lowercase words joined by hyphens, at most",
    "48 characters) that stays fixed: rename it with 'pad edit --title'. Keys are",
    "never reused, archived scratchpads included. The id is generated once per",
    "run; if the answer is lost, check 'hivemind pad show <key>' and retry only",
    "with --id <id>.",
  ].join("\n"),
  args: [{ name: "key", description: "The new scratchpad's key", required: true }],
  options: {
    title: { type: "string", valueName: "title", description: "Title (required)" },
    purpose: { type: "string", valueName: "text", description: "What it is for, one line" },
    ...BODY_OPTIONS,
    links: LINKS_OPTION,
    pin: { type: "boolean", description: `Pin it (at most ${MAX_PINNED_SCRATCHPADS} pinned)` },
    id: idOption("scratchpad"),
    session: ATTRIBUTION_OPTION,
    project: PROJECT_OPTION,
  },
  examples: [
    'hivemind pad create release --title "Release checklist" --pin --body-file release.md',
    'hivemind pad create spike --title "Parser spike" --links "plan:PLAN-3 https://github.com/org/repo/issues/9"',
  ],
  async run(context) {
    const key = context.args[0] as string;
    if (!customScratchpadKeySchema.safeParse(key).success) {
      throw usageError(
        "<key> must be lowercase letters and digits in words joined by hyphens, starting with a letter, at most 48 characters, and not shaped like a UUID.",
        `The built-in keys ${BUILT_IN_SCRATCHPAD_KEYS.join(", ")} are taken.`,
      );
    }
    const title = titleOf(stringOption(context, "title"));
    if (title === undefined) throw usageError("--title is required: 1 to 120 characters.");
    const purpose = purposeOf(stringOption(context, "purpose"));
    const links = linksOf(context);
    const scratchpadId = creationId(context);
    const sessionId = optionalSessionOf(context);
    const body = await readTextFlags(
      context,
      { text: "body", file: "body-file" },
      MAX_SCRATCHPAD_BODY_BYTES,
    );
    const projectId = await projectOf(context);
    const api = await context.api();
    const result = await createWithRecovery(
      context,
      { what: "scratchpad", id: scratchpadId, inspect: `hivemind pad show ${scratchpadId}` },
      () =>
        api.createScratchpad(projectId, {
          scratchpadId,
          key,
          title,
          purpose,
          body,
          links,
          pinned: context.options.pin === true ? true : undefined,
          sessionId,
        }),
    );
    const verb = result.created ? "Created" : "Found existing";
    context.report.info(
      `${verb} scratchpad ${result.scratchpad.key} (${result.scratchpad.id}), revision ${result.scratchpad.revision}.`,
    );
    return { data: result, human: [result.scratchpad.key] };
  },
};

export const padEdit: CommandDefinition = {
  name: "pad edit",
  summary: "Replace a scratchpad's title, purpose, body or links",
  description: [
    "Replaces the given fields if the scratchpad is still at --expected-revision,",
    "and moves it to the next revision; 'pad history' keeps every earlier one.",
    "If someone changed it since you read it, nothing is written and the answer",
    "is CONFLICT (exit 2) naming the current revision: read it again with",
    "'hivemind pad show <pad>', merge, and retry. On project-plan only the body",
    "and links can change; the other built-ins are read-only.",
  ].join("\n"),
  args: [PAD_ARG],
  options: {
    "expected-revision": EXPECTED_REVISION_OPTION,
    title: { type: "string", valueName: "title", description: "New title" },
    purpose: { type: "string", valueName: "text", description: "New purpose" },
    "clear-purpose": { type: "boolean", description: "Remove the purpose" },
    ...BODY_OPTIONS,
    "clear-body": { type: "boolean", description: "Remove the body" },
    links: { ...LINKS_OPTION, description: `${LINKS_OPTION.description}; replaces all links` },
    "clear-links": { type: "boolean", description: "Remove every link" },
    session: ATTRIBUTION_OPTION,
    project: PROJECT_OPTION,
  },
  examples: [
    "hivemind pad edit project-plan --expected-revision 4 --body-file plan.md",
    'hivemind pad edit release --expected-revision 2 --title "Release 0.3" --clear-links',
  ],
  async run(context) {
    const padRef = padRefOf(context.args[0] as string);
    const expectedRevision = expectedRevisionOf(context);
    const title = titleOf(stringOption(context, "title"));
    const purposeText = purposeOf(stringOption(context, "purpose"));
    const clearPurpose = context.options["clear-purpose"] === true;
    const clearBody = context.options["clear-body"] === true;
    const clearLinks = context.options["clear-links"] === true;
    const linkInputs = linksOf(context);
    if (clearPurpose && purposeText !== undefined) {
      throw usageError("--clear-purpose cannot be used with --purpose.");
    }
    if (clearLinks && linkInputs !== undefined) {
      throw usageError("--clear-links cannot be used with --links.");
    }
    const sessionId = optionalSessionOf(context);
    const bodyText = await readTextFlags(
      context,
      { text: "body", file: "body-file" },
      MAX_SCRATCHPAD_BODY_BYTES,
    );
    if (clearBody && bodyText !== undefined) {
      throw usageError("--clear-body cannot be used with --body or --body-file.");
    }
    const purpose = clearPurpose ? null : purposeText;
    const body = clearBody ? null : bodyText;
    const links = clearLinks ? [] : linkInputs;
    if ([title, purpose, body, links].every((value) => value === undefined)) {
      throw usageError(
        "Nothing to change: pass --title, --purpose, --body, --body-file, --links or a --clear- flag.",
      );
    }
    const projectId = await projectOf(context);
    const result = await (await context.api()).updateScratchpad(projectId, {
      padRef,
      expectedRevision,
      title,
      purpose,
      body,
      links,
      sessionId,
    });
    const { key, revision } = result.scratchpad;
    return {
      data: result,
      human: [
        result.changed
          ? `Updated ${key} to revision ${revision}.`
          : `${key} already matched (revision ${revision}).`,
      ],
    };
  },
};

export const padNote: CommandDefinition = {
  name: "pad note",
  summary: "List a scratchpad's notes, or append one",
  description: [
    "Without --message or --message-file, lists the notes newest first, one",
    "page at a time. With one of them, appends a markdown note (at most 4 KiB)",
    "attributed to you and your Session. Notes are never edited or removed, and",
    "concurrent notes are all kept. The note's id is generated once per run;",
    "after a lost answer, check 'hivemind pad note <pad>' and retry only with",
    "--id <id>.",
  ].join("\n"),
  args: [PAD_ARG],
  options: {
    message: { type: "string", valueName: "markdown", description: "Append this note" },
    "message-file": {
      type: "string",
      valueName: "path",
      description: "Append the note in a file, or stdin with -",
    },
    links: LINKS_OPTION,
    id: idOption("note"),
    limit: LIMIT_OPTION,
    cursor: CURSOR_OPTION,
    session: ATTRIBUTION_OPTION,
    project: PROJECT_OPTION,
  },
  examples: [
    "hivemind pad note release",
    'hivemind pad note release --message "Changeset added." --links "task:7a2e3d4c-5b6a-4f90-8b1c-2d3e4f5a6b7c"',
  ],
  async run(context) {
    const padRef = padRefOf(context.args[0] as string);
    const appending =
      context.options.message !== undefined || context.options["message-file"] !== undefined;
    if (!appending) {
      for (const flag of ["id", "links"]) {
        if (context.options[flag] !== undefined) {
          throw usageError(
            `--${flag} applies only when appending with --message or --message-file.`,
          );
        }
      }
      const page = pageOf(context);
      const projectId = await projectOf(context);
      const notes = await (await context.api()).listScratchpadNotes(projectId, padRef, page);
      return { data: notes, human: pageLines(notes, noteLine, "No notes.") };
    }
    if (context.options.limit !== undefined || context.options.cursor !== undefined) {
      throw usageError("--limit and --cursor apply only when listing notes.");
    }
    const links = linksOf(context);
    const noteId = creationId(context);
    const sessionId = optionalSessionOf(context);
    const text = (await readTextFlags(
      context,
      { text: "message", file: "message-file" },
      MAX_SCRATCHPAD_NOTE_BYTES,
    )) as string;
    const projectId = await projectOf(context);
    const api = await context.api();
    const result = await createWithRecovery(
      context,
      { what: "note", id: noteId, inspect: `hivemind pad note ${padRef}` },
      () => api.appendScratchpadNote(projectId, { padRef, noteId, text, links, sessionId }),
    );
    return {
      data: result,
      usage: { projectId, sessionId, source: "pad note", reportText: text },
      human: [result.created ? `Noted ${result.note.id}.` : `Already noted ${result.note.id}.`],
    };
  },
};

export const padHistory: CommandDefinition = {
  name: "pad history",
  summary: "List a scratchpad's revisions, newest first",
  description: [
    "Each revision records the full title, purpose, body and links after a",
    "create, edit or archive, with who made it and when. Pins are not revisions.",
  ].join("\n"),
  args: [PAD_ARG],
  options: { limit: LIMIT_OPTION, cursor: CURSOR_OPTION, project: PROJECT_OPTION },
  examples: ["hivemind pad history release", "hivemind pad history project-plan --json"],
  async run(context) {
    const padRef = padRefOf(context.args[0] as string);
    const page = pageOf(context);
    const projectId = await projectOf(context);
    const revisions = await (await context.api()).listScratchpadRevisions(projectId, padRef, page);
    return { data: revisions, human: pageLines(revisions, revisionLine, "No revisions.") };
  },
};

function positionOf(context: CommandContext): number | undefined {
  const value = stringOption(context, "position");
  if (value === undefined) return undefined;
  const position = /^[1-9][0-9]?$/.test(value) ? Number(value) : Number.NaN;
  if (!(position >= 1 && position <= MAX_PINNED_SCRATCHPADS)) {
    throw usageError(`--position must be a whole number from 1 to ${MAX_PINNED_SCRATCHPADS}.`);
  }
  return position;
}

export const padPin: CommandDefinition = {
  name: "pad pin",
  summary: "Pin a custom scratchpad into the briefing",
  description: [
    `Pinned scratchpads (at most ${MAX_PINNED_SCRATCHPADS}) appear in 'hivemind briefing' and`,
    "first in 'pad list'. Without --position the scratchpad goes last; with it,",
    "the others move down. Pinning needs no expected revision and does not",
    "change the revision.",
  ].join("\n"),
  args: [PAD_ARG],
  options: {
    position: {
      type: "string",
      valueName: "n",
      description: `Position, 1-${MAX_PINNED_SCRATCHPADS} (default: last)`,
    },
    session: ATTRIBUTION_OPTION,
    project: PROJECT_OPTION,
  },
  examples: ["hivemind pad pin release", "hivemind pad pin release --position 1"],
  async run(context) {
    const padRef = padRefOf(context.args[0] as string);
    const position = positionOf(context);
    const sessionId = optionalSessionOf(context);
    const projectId = await projectOf(context);
    const result = await (await context.api()).pinScratchpad(projectId, {
      padRef,
      pinned: true,
      position,
      sessionId,
    });
    const { key, pinnedPosition } = result.scratchpad;
    return {
      data: result,
      human: [
        result.changed
          ? `Pinned ${key} at ${pinnedPosition}.`
          : `${key} is already pinned at ${pinnedPosition}.`,
      ],
    };
  },
};

export const padUnpin: CommandDefinition = {
  name: "pad unpin",
  summary: "Unpin a custom scratchpad",
  args: [PAD_ARG],
  options: { session: ATTRIBUTION_OPTION, project: PROJECT_OPTION },
  examples: ["hivemind pad unpin release"],
  async run(context) {
    const padRef = padRefOf(context.args[0] as string);
    const sessionId = optionalSessionOf(context);
    const projectId = await projectOf(context);
    const result = await (await context.api()).pinScratchpad(projectId, {
      padRef,
      pinned: false,
      sessionId,
    });
    const { key } = result.scratchpad;
    return {
      data: result,
      human: [result.changed ? `Unpinned ${key}.` : `${key} was not pinned.`],
    };
  },
};

export const padArchive: CommandDefinition = {
  name: "pad archive",
  summary: "Archive a custom scratchpad",
  description: [
    "Archives the scratchpad if it is still at --expected-revision, and unpins",
    "it. It then accepts no edits, notes or pins, but 'pad show', 'pad note' and",
    "'pad history' still read it, and 'pad list --archived' lists it. Its key",
    "is not reused. Archiving cannot be undone.",
  ].join("\n"),
  args: [PAD_ARG],
  options: {
    "expected-revision": EXPECTED_REVISION_OPTION,
    session: ATTRIBUTION_OPTION,
    project: PROJECT_OPTION,
  },
  examples: ["hivemind pad archive spike --expected-revision 3"],
  async run(context) {
    const padRef = padRefOf(context.args[0] as string);
    const expectedRevision = expectedRevisionOf(context);
    const sessionId = optionalSessionOf(context);
    const projectId = await projectOf(context);
    const result = await (await context.api()).archiveScratchpad(projectId, {
      padRef,
      expectedRevision,
      sessionId,
    });
    const { key } = result.scratchpad;
    return {
      data: result,
      human: [result.changed ? `Archived ${key}.` : `${key} is already archived.`],
    };
  },
};

function briefingLines(briefing: ApiProjectBriefing): string[] {
  const plan = briefing.projectPlan;
  const lines = [`Project ${briefing.projectId} at ${briefing.asOf}`, ""];
  lines.push(`== ${plan.scratchpad.title} (revision ${plan.scratchpad.revision}) ==`);
  lines.push(
    ...(plan.scratchpad.body === null
      ? [
          "No overview yet: 'hivemind pad edit project-plan --expected-revision 0 --body-file <file>'.",
        ]
      : plan.scratchpad.body.replace(/\n$/, "").split("\n")),
  );
  lines.push("", ...projectPlanLines(plan.view));
  lines.push("", `== ${briefing.activeThreads.scratchpad.title} ==`);
  lines.push(...activeThreadsLines(briefing.activeThreads.view));
  if (briefing.issuesBacklog.view.available)
    lines.push("", ...backlogLines(briefing.issuesBacklog.view, true));
  lines.push("", "== Pinned ==");
  if (briefing.pinned.items.length === 0) lines.push("None: 'hivemind pad pin <pad>'.");
  for (const pad of briefing.pinned.items) lines.push("", ...padLines(pad));
  return lines;
}

export const briefing: CommandDefinition = {
  name: "briefing",
  summary: "Show the Project plan, live work and pinned scratchpads in one read",
  description: [
    "Reads the project-plan scratchpad with the current Plans, blockers and",
    "decisions, the active threads (live Sessions with their focus, claims and",
    "Scopes, and recent handoffs), and every pinned scratchpad, all as of one",
    "moment. Each list holds a bounded number of entries; 'complete' in --json",
    "says which have more.",
  ].join("\n"),
  options: {
    project: PROJECT_OPTION,
    session: {
      ...SESSION_OPTION,
      description: "Attribute token estimates to this Session (default HIVEMIND_SESSION)",
    },
  },
  examples: ["hivemind briefing", "hivemind briefing --json"],
  async run(context) {
    const projectId = await projectOf(context);
    const sessionId = usageSessionOf(context);
    const result = await (await context.api()).getProjectBriefing(projectId);
    return {
      usage: {
        projectId,
        sessionId,
        source: "briefing",
        handoffs: result.activeThreads.view.handoffs.items.length,
      },
      data: result,
      human: briefingLines(result),
    };
  },
};
