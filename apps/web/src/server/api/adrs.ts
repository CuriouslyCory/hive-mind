import {
  type Adr,
  type AdrProblem,
  type AdrSummary,
  type AdrSyncState,
  type AdrSyncWarning,
  adrContentSha256,
  formatAdrNumber,
  MAX_ADR_PROBLEM_MESSAGE_LENGTH,
  MAX_ADR_PROBLEMS,
  MAX_ADR_SUPERSEDES,
  MAX_ADR_SYNC_WARNINGS,
  MAX_ADR_WARNINGS,
  parseAdrContent,
  parseAdrFileName,
  validateAdrSet,
} from "@hivemind/contract";
import {
  type AdrContentInput,
  type AdrSyncEntry,
  type AdrSyncNotice,
  type AdrSyncState as AdrSyncStateRecord,
  type AdrSyncSummary,
  type AdrView,
  type AdrWithChain,
  getAdr as getAdrRecord,
  listAdrs as listAdrRecords,
  reserveAdr as reserveAdrRecord,
  storeAdrContents,
  syncAdrs as syncAdrRecords,
} from "@hivemind/db";
import { apiError } from "./authorize";
import { adrNotFound, authorizeProject, coordinationError } from "./coordination-auth";
import { api } from "./implementer";
import { decodeKeysetCursor, encodeKeysetCursor, INT4_POSITION } from "./keyset";
import { pageLimit } from "./pagination";

const LISTED_PROBLEMS = 20;

export const listAdrs = api.projects.adrs.list.handler(
  async ({ input, context: { principal, db } }) => {
    await authorizeProject(db, principal, input.id, ["adr:read"]);
    const limit = pageLimit(input.limit);
    const scope = ["adrs", input.id, input.status, input.state];
    const beforeNumber = input.cursor
      ? Number(decodeKeysetCursor(scope, input.cursor, [INT4_POSITION])[0])
      : undefined;
    const page = await listAdrRecords(db, {
      projectId: input.id,
      status: input.status,
      state: input.state,
      limit,
      beforeNumber,
    });
    const last = page.items.at(-1);
    return {
      items: page.items.map(toAdrSummaryDto),
      nextCursor: page.hasMore && last ? encodeKeysetCursor(scope, [String(last.number)]) : null,
      lastSync: toAdrSyncStateDto(page.sync),
    };
  },
);

export const reserveAdr = api.projects.adrs.reserve.handler(
  async ({ input, context: { principal, db } }) => {
    const access = await authorizeProject(db, principal, input.id, ["adr:write"]);
    const outcome = await reserveAdrRecord(db, {
      projectId: input.id,
      principal: access.principal,
      sessionId: input.sessionId,
      id: input.adrId,
      title: input.title,
      slug: input.slug,
      gitBranch: input.gitBranch,
      floor: input.floor,
    });
    switch (outcome.status) {
      case "created":
      case "replay": {
        const found = await getAdrRecord(db, { projectId: input.id, number: outcome.adr.number });
        if (!found) throw new Error(`ADR ${outcome.adr.id} was not found after its reservation.`);
        return { adr: toAdrDto(found), created: outcome.status === "created" };
      }
      case "floor_too_high":
      case "numbers_exhausted":
        throw apiError("CONFLICT", outcome.message);
      case "invalid":
        throw apiError("BAD_REQUEST", outcome.message);
      default:
        throw coordinationError(outcome);
    }
  },
);

export const getAdr = api.projects.adrs.get.handler(
  async ({ input, context: { principal, db } }) => {
    await authorizeProject(db, principal, input.id, ["adr:read"]);
    const found = await getAdrRecord(db, { projectId: input.id, number: input.number });
    if (!found) throw adrNotFound();
    return { adr: toAdrDto(found), lastSync: toAdrSyncStateDto(found.sync) };
  },
);

export const uploadAdrContents = api.projects.adrs.contents.handler(
  async ({ input, context: { principal, db } }) => {
    const access = await authorizeProject(db, principal, input.id, ["adr:write"]);
    const checked = await Promise.all(input.files.map(checkAdrFile));
    const items = checked.flatMap((file) => (file.item ? [file.item] : []));
    let stored = new Set<string>();
    if (items.length > 0) {
      const outcome = await storeAdrContents(db, {
        projectId: input.id,
        principal: access.principal,
        items,
      });
      if (outcome.status !== "ok") {
        throw new Error(`storeAdrContents refused parsed files: ${JSON.stringify(outcome)}`);
      }
      stored = new Set(outcome.stored);
    }
    return {
      files: checked.map(({ sha256, item, errors, warnings }) => ({
        sha256,
        valid: item !== null,
        created: stored.has(sha256),
        errors: errors.slice(0, MAX_ADR_PROBLEMS).map(toProblem),
        warnings: warnings.slice(0, MAX_ADR_PROBLEMS).map(toProblem),
      })),
    };
  },
);

interface CheckedAdrFile {
  sha256: string;
  item: AdrContentInput | null;
  errors: AdrProblem[];
  warnings: AdrProblem[];
}

async function checkAdrFile(file: { sha256: string; content: string }): Promise<CheckedAdrFile> {
  const parsed = parseAdrContent(file.content);
  const errors: AdrProblem[] = parsed.ok ? [] : [...parsed.errors];
  const warnings: AdrProblem[] = parsed.ok ? [...parsed.adr.warnings] : [];
  if (parsed.ok && parsed.adr.supersedes.length > MAX_ADR_SUPERSEDES) {
    errors.push({
      code: "ADR_SUPERSEDES_INVALID",
      message: `supersedes lists ${parsed.adr.supersedes.length} ADRs; an ADR may supersede at most ${MAX_ADR_SUPERSEDES}.`,
    });
  }
  if ((await adrContentSha256(file.content)) !== file.sha256) {
    errors.push({ code: "ADR_SHA256_MISMATCH", message: "The sha256 does not match the content." });
  }
  if (!parsed.ok || errors.length > 0) return { sha256: file.sha256, item: null, errors, warnings };
  const { title, status, date, supersedes } = parsed.adr;
  return {
    sha256: file.sha256,
    item: {
      sha256: file.sha256,
      contentMd: file.content,
      title,
      status,
      date,
      supersedes,
      warnings: warnings.slice(0, MAX_ADR_WARNINGS).map(toProblem),
    },
    errors,
    warnings,
  };
}

export const syncAdrs = api.projects.adrs.sync.handler(
  async ({ input, context: { principal, db } }) => {
    const access = await authorizeProject(db, principal, input.id, ["adr:write"]);
    const entries: AdrSyncEntry[] = input.entries.map((entry) => {
      const name = parseAdrFileName(entry.fileName);
      if (!name.ok) throw apiError("BAD_REQUEST", name.error.message);
      return {
        path: `${input.directory}/${entry.fileName}`,
        sha256: entry.sha256,
        number: name.number,
        slug: name.slug,
      };
    });
    const outcome = await syncAdrRecords(db, {
      projectId: input.id,
      principal: access.principal,
      sessionId: input.sessionId,
      commitSha: input.commitSha,
      baseCommitSha: input.baseCommitSha,
      forced: input.forced ?? false,
      entries,
    });
    switch (outcome.status) {
      case "ok": {
        const { summary } = outcome;
        const warnings = outcome.replay ? [] : syncWarnings(summary);
        return {
          changed: !outcome.replay,
          lastSync: toSyncStateDto(summary.lastSync),
          previousCommitSha: summary.previousCommitSha,
          forced: summary.forced,
          added: summary.added,
          updated: summary.updated,
          removed: summary.removed,
          unchanged: summary.unchanged,
          changes: outcome.replay
            ? []
            : summary.changes.map(({ number, change, path, statusFrom, statusTo }) => ({
                number,
                change,
                path,
                statusFrom,
                statusTo,
              })),
          warnings: {
            items: warnings.slice(0, MAX_ADR_SYNC_WARNINGS),
            complete: warnings.length <= MAX_ADR_SYNC_WARNINGS,
          },
        };
      }
      case "duplicate_numbers":
        throw apiError(
          "CONFLICT",
          `More than one file has the same ADR number: ${listed(
            outcome.duplicates.map(
              ({ number, paths }) => `${formatAdrNumber(number)} (${paths.join(", ")})`,
            ),
          )}`,
        );
      case "stale_base":
        throw apiError(
          "CONFLICT",
          `The ADR copy is at ${commitName(outcome.currentCommitSha)}, not ` +
            `${commitName(input.baseCommitSha)}. Another ADR sync finished first.`,
        );
      case "commit_mismatch":
        throw apiError(
          "CONFLICT",
          `Commit ${outcome.currentCommitSha} was already synced with different files.`,
        );
      case "invalid":
        throw apiError(
          "BAD_REQUEST",
          `ADR sync refused: ${listed(
            outcome.problems.map(({ path, message }) =>
              truncated(path ? `${path}: ${message}` : message),
            ),
          )}`,
        );
      default:
        throw coordinationError(outcome);
    }
  },
);

function commitName(sha: string | null): string {
  return sha ? `commit ${sha}` : "no commit (never synced)";
}

function listed(items: string[]): string {
  const shown = items.slice(0, LISTED_PROBLEMS).join("; ");
  const more = items.length - LISTED_PROBLEMS;
  return more > 0 ? `${shown}; and ${more} more.` : `${shown}.`;
}

function syncWarnings(summary: AdrSyncSummary): AdrSyncWarning[] {
  const warnings: AdrSyncWarning[] = summary.notices
    .filter(
      (notice) => summary.previousCommitSha !== null || notice.code !== "ADR_NUMBER_UNRESERVED",
    )
    .map((notice) => ({
      number: notice.number,
      path: notice.path,
      code: notice.code,
      message: truncated(noticeMessage(notice)),
    }));
  const pathOf = new Map(summary.files.map((file) => [file.number, file.path]));
  for (const warning of validateAdrSet(summary.files).warnings) {
    const path = pathOf.get(warning.number);
    if (!path) continue;
    warnings.push({
      number: warning.number,
      path,
      code: warning.code,
      message: truncated(warning.message),
    });
  }
  return warnings.sort((a, b) => a.number - b.number);
}

function noticeMessage(notice: AdrSyncNotice): string {
  const name = formatAdrNumber(notice.number);
  switch (notice.code) {
    case "ADR_NUMBER_UNRESERVED":
      return `${name} was not reserved with hivemind adr new.`;
    case "ADR_RESERVATION_TAKEN": {
      const { title, slug } = notice.reservation;
      return `${name} was reserved for "${title}" (${slug}), but ${notice.path} took the number. The reserved ADR needs a new number: run hivemind adr new for it.`;
    }
    case "ADR_SLUG_DIFFERS_FROM_RESERVATION":
      return `${notice.path} has the slug ${notice.slug}; ${name} was reserved as ${notice.reservation.slug}.`;
  }
}

export function truncated(message: string): string {
  if (message.length <= MAX_ADR_PROBLEM_MESSAGE_LENGTH) return message;
  let end = MAX_ADR_PROBLEM_MESSAGE_LENGTH - 1;
  const last = message.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return `${message.slice(0, end)}…`;
}

function toProblem({ code, message }: { code: string; message: string }): AdrProblem {
  return { code, message: truncated(message) };
}

function warningsOf(view: AdrView): AdrProblem[] {
  return view.warnings.slice(0, MAX_ADR_WARNINGS).map(toProblem);
}

export function toAdrSummaryDto(view: AdrView): AdrSummary {
  return {
    id: view.id,
    projectId: view.projectId,
    number: view.number,
    state: view.state,
    title: view.title,
    slug: view.slug,
    path: view.path,
    status: view.status,
    date: view.date,
    supersedes: [...view.supersedes],
    contentSha256: view.contentSha256,
    commitSha: view.commitSha,
    syncedAt: view.syncedAt?.toISOString() ?? null,
    reservation: view.reservation && {
      title: view.reservation.title,
      slug: view.reservation.slug,
      gitBranch: view.reservation.gitBranch,
      reservedBy: { ...view.reservation.principal },
      sessionId: view.reservation.sessionId,
      reservedAt: view.reservation.reservedAt.toISOString(),
    },
    reservationTaken: view.reservationTaken,
    warningCount: warningsOf(view).length,
    createdAt: view.createdAt.toISOString(),
    updatedAt: view.updatedAt.toISOString(),
  };
}

export function toAdrDto({ adr: view, supersededBy }: AdrWithChain): Adr {
  return {
    ...toAdrSummaryDto(view),
    content: view.contentMd,
    supersededBy: supersededBy.filter((link) => link.depth === 1).map((link) => link.number),
    warnings: warningsOf(view),
  };
}

function toSyncStateDto(state: AdrSyncStateRecord): AdrSyncState {
  return {
    commitSha: state.commitSha,
    syncedAt: state.syncedAt.toISOString(),
    syncedBy: { ...state.syncedBy },
  };
}

export function toAdrSyncStateDto(state: AdrSyncStateRecord | null): AdrSyncState | null {
  return state && toSyncStateDto(state);
}
