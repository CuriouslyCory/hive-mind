import { and, asc, desc, eq, inArray, type SQL, sql } from "drizzle-orm";
import { type AdrSyncState, isReservationTaken, storedSyncState } from "./adr.ts";
import { type Transaction, withReadSnapshot } from "./coordination.ts";
import type { Db } from "./index.ts";
import type { Principal } from "./principal.ts";
import {
  type Adr,
  type AdrContentWarning,
  type AdrState,
  type AdrStatus,
  adr,
  adrContent,
} from "./schema/adr.ts";
import { project } from "./schema/project.ts";

export interface AdrReservation {
  title: string;
  slug: string;
  gitBranch: string | null;
  principal: Principal;
  sessionId: string | null;
  reservedAt: Date;
}

export interface AdrView {
  id: string;
  projectId: string;
  number: number;
  state: AdrState;
  slug: string;
  path: string | null;
  title: string;
  status: AdrStatus | null;
  date: string | null;
  supersedes: number[];
  warnings: AdrContentWarning[];
  contentSha256: string | null;
  commitSha: string | null;
  syncedAt: Date | null;
  reservation: AdrReservation | null;
  reservationTaken: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface AdrDetail extends AdrView {
  contentMd: string | null;
}

export interface AdrLink {
  number: number;
  depth: number;
  found: boolean;
  title: string | null;
  status: AdrStatus | null;
  state: AdrState | null;
}

export const MAX_ADR_CHAIN_DEPTH = 10;

const adrViewColumns = {
  row: adr,
  title: adrContent.title,
  status: adrContent.status,
  date: adrContent.date,
  supersedes: adrContent.supersedes,
  warnings: adrContent.warnings,
};

const withContent = and(
  eq(adrContent.projectId, adr.projectId),
  eq(adrContent.contentSha256, adr.contentSha256),
);

function selectAdrViews(tx: Db | Transaction) {
  return tx.select(adrViewColumns).from(adr).leftJoin(adrContent, withContent);
}

type AdrViewRow = Awaited<ReturnType<ReturnType<typeof selectAdrViews>["where"]>>[number];

function reservationOf(row: Adr): AdrReservation | null {
  if (row.reservedTitle === null || row.reservedSlug === null) return null;
  const principal: Principal | null =
    row.reservedByKind === "user" && row.reservedByUserId
      ? { kind: "user", userId: row.reservedByUserId }
      : row.reservedByKind === "project_key" && row.reservedByKeyId
        ? { kind: "project_key", keyId: row.reservedByKeyId }
        : null;
  if (!principal) throw new Error(`adr ${row.id} has a reservation without a principal`);
  return {
    title: row.reservedTitle,
    slug: row.reservedSlug,
    gitBranch: row.gitBranch,
    principal,
    sessionId: row.reservedSessionId,
    reservedAt: row.createdAt,
  };
}

function toAdrView({ row, title, status, date, supersedes, warnings }: AdrViewRow): AdrView {
  return {
    id: row.id,
    projectId: row.projectId,
    number: row.number,
    state: row.state,
    slug: row.slug,
    path: row.path,
    title: title ?? row.reservedTitle ?? "",
    status,
    date,
    supersedes: supersedes ?? [],
    warnings: warnings ?? [],
    contentSha256: row.contentSha256,
    commitSha: row.commitSha,
    syncedAt: row.syncedAt,
    reservation: reservationOf(row),
    reservationTaken: isReservationTaken(row, title),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export async function readAdrSyncState(
  tx: Db | Transaction,
  projectId: string,
): Promise<AdrSyncState | null> {
  const [row] = await tx
    .select({
      syncedCommitSha: project.adrSyncedCommitSha,
      syncedAt: project.adrSyncedAt,
      syncedByKind: project.adrSyncedByKind,
      syncedByUserId: project.adrSyncedByUserId,
      syncedByKeyId: project.adrSyncedByKeyId,
    })
    .from(project)
    .where(eq(project.id, projectId));
  return row?.syncedCommitSha ? storedSyncState(row) : null;
}

export interface ListAdrsInput {
  projectId: string;
  status?: AdrStatus;
  state?: AdrState;
  limit: number;
  beforeNumber?: number;
}

export interface AdrPage {
  items: AdrView[];
  hasMore: boolean;
  sync: AdrSyncState | null;
}

export async function listAdrs(db: Db, input: ListAdrsInput): Promise<AdrPage> {
  return withReadSnapshot(db, (tx) => readAdrs(tx, input));
}

export async function readAdrs(tx: Db | Transaction, input: ListAdrsInput): Promise<AdrPage> {
  const page = await readAdrItems(tx, input);
  return { ...page, sync: await readAdrSyncState(tx, input.projectId) };
}

export async function readAdrItems(
  tx: Db | Transaction,
  input: ListAdrsInput,
): Promise<Omit<AdrPage, "sync">> {
  const conditions: SQL[] = [eq(adr.projectId, input.projectId)];
  if (input.status) conditions.push(eq(adrContent.status, input.status));
  if (input.state) conditions.push(eq(adr.state, input.state));
  if (input.beforeNumber !== undefined) {
    conditions.push(sql`${adr.number} < ${input.beforeNumber}`);
  }
  const rows = await selectAdrViews(tx)
    .where(and(...conditions))
    .orderBy(desc(adr.number))
    .limit(input.limit + 1);
  return { items: rows.slice(0, input.limit).map(toAdrView), hasMore: rows.length > input.limit };
}

export interface AdrWithChain {
  adr: AdrDetail;
  supersedes: AdrLink[];
  supersededBy: AdrLink[];
  chainTruncated: boolean;
  sync: AdrSyncState | null;
}

export async function getAdr(
  db: Db,
  input: { projectId: string; number: number },
): Promise<AdrWithChain | undefined> {
  return withReadSnapshot(db, (tx) => readAdr(tx, input));
}

export async function readAdr(
  tx: Db | Transaction,
  input: { projectId: string; number: number },
): Promise<AdrWithChain | undefined> {
  const [found] = await tx
    .select({ ...adrViewColumns, contentMd: adrContent.contentMd })
    .from(adr)
    .leftJoin(adrContent, withContent)
    .where(and(eq(adr.projectId, input.projectId), eq(adr.number, input.number)))
    .limit(1);
  if (!found) return undefined;
  const view = toAdrView(found);
  const back = await supersedesChain(tx, input.projectId, view);
  const forward = await supersededByChain(tx, input.projectId, view.number);
  return {
    adr: { ...view, contentMd: found.contentMd },
    supersedes: back.links,
    supersededBy: forward.links,
    chainTruncated: back.truncated || forward.truncated,
    sync: await readAdrSyncState(tx, input.projectId),
  };
}

async function viewsByNumber(
  tx: Db | Transaction,
  projectId: string,
  numbers: number[],
): Promise<Map<number, AdrView>> {
  if (numbers.length === 0) return new Map();
  const rows = await selectAdrViews(tx).where(
    and(eq(adr.projectId, projectId), inArray(adr.number, numbers)),
  );
  return new Map(rows.map((row) => [row.row.number, toAdrView(row)]));
}

function linkOf(number: number, depth: number, view: AdrView | undefined): AdrLink {
  if (!view || view.state === "reserved") {
    return { number, depth, found: false, title: null, status: null, state: view?.state ?? null };
  }
  return { number, depth, found: true, title: view.title, status: view.status, state: view.state };
}

async function supersedesChain(
  tx: Db | Transaction,
  projectId: string,
  start: AdrView,
): Promise<{ links: AdrLink[]; truncated: boolean }> {
  const links: AdrLink[] = [];
  const seen = new Set([start.number]);
  let frontier = [...new Set(start.supersedes)].filter((n) => !seen.has(n));
  for (let depth = 1; frontier.length > 0; depth++) {
    if (depth > MAX_ADR_CHAIN_DEPTH) return { links, truncated: true };
    for (const n of frontier) seen.add(n);
    const views = await viewsByNumber(tx, projectId, frontier);
    const next = new Set<number>();
    for (const number of frontier.sort((a, b) => a - b)) {
      const view = views.get(number);
      links.push(linkOf(number, depth, view));
      if (view && view.state !== "reserved") {
        for (const target of view.supersedes) if (!seen.has(target)) next.add(target);
      }
    }
    frontier = [...next];
  }
  return { links, truncated: false };
}

async function supersededByChain(
  tx: Db | Transaction,
  projectId: string,
  number: number,
): Promise<{ links: AdrLink[]; truncated: boolean }> {
  const links: AdrLink[] = [];
  const seen = new Set([number]);
  let frontier = [number];
  for (let depth = 1; frontier.length > 0; depth++) {
    const rows = await selectAdrViews(tx)
      .where(
        and(
          eq(adr.projectId, projectId),
          eq(adr.state, "published"),
          sql`${adrContent.supersedes} && array[${sql.join(
            frontier.map((n) => sql`${n}`),
            sql`, `,
          )}]::int[]`,
        ),
      )
      .orderBy(asc(adr.number));
    const successors = rows.map(toAdrView).filter((view) => !seen.has(view.number));
    if (successors.length === 0) break;
    if (depth > MAX_ADR_CHAIN_DEPTH) return { links, truncated: true };
    for (const view of successors) {
      seen.add(view.number);
      links.push(linkOf(view.number, depth, view));
    }
    frontier = successors.map((view) => view.number);
  }
  return { links, truncated: false };
}

export async function recentAdrs(
  db: Db,
  input: { projectId: string; limit: number },
): Promise<AdrView[]> {
  return withReadSnapshot(db, (tx) => readRecentAdrs(tx, input));
}

export async function readRecentAdrs(
  tx: Db | Transaction,
  input: { projectId: string; limit: number },
): Promise<AdrView[]> {
  const rows = await selectAdrViews(tx)
    .where(and(eq(adr.projectId, input.projectId), eq(adr.state, "published")))
    .orderBy(desc(adr.syncedAt), desc(adr.number))
    .limit(input.limit);
  return rows.map(toAdrView);
}
