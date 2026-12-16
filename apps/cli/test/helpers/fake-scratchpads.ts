import { randomUUID } from "node:crypto";
import type { ServerResponse } from "node:http";
import { BUILT_IN_SCRATCHPADS, type BuiltInScratchpadKey } from "@hivemind/contract";
import { sendJson, sendOrpcError } from "./api-server.ts";
import type { CoordinationRequest, FakeOwner } from "./fake-coordination.ts";

type Actor = { kind: "user"; userId: string } | { kind: "project_key"; keyId: string };
type Link = Record<string, unknown> & { kind: string };

export interface FakePadRow {
  id: string;
  projectId: string;
  key: string;
  kind: "custom" | "project_plan";
  title: string;
  purpose: string | null;
  body: string | null;
  links: Link[];
  revision: number;
  pinnedPosition: number | null;
  archivedAt: string | null;
  createdBy: Actor;
  updatedBy: Actor;
  updatedSessionId: string | null;
  createdAt: string;
  updatedAt: string;
}

interface FakeNote {
  id: string;
  projectId: string;
  scratchpadId: string;
  seq: string;
  text: string;
  links: Link[];
  actor: Actor;
  actorSessionId: string | null;
  createdAt: string;
}

interface FakeRevision {
  scratchpadId: string;
  revision: number;
  change: "created" | "edited" | "archived";
  title: string;
  purpose: string | null;
  body: string | null;
  links: Link[];
  actor: Actor;
  actorSessionId: string | null;
  createdAt: string;
}

export interface FakeScratchpadViews {
  projectPlan(projectId: string): Record<string, unknown>;
  activeThreads(projectId: string): Record<string, unknown>;
  planLink(projectId: string, planRef: string): Link | undefined;
}

export interface FakeScratchpads {
  pads: Map<string, FakePadRow>;
  notes: FakeNote[];
  handle(request: CoordinationRequest, response: ServerResponse): void | Promise<void>;
}

const now = () => new Date().toISOString();
const BUILT_IN_KEYS = Object.keys(BUILT_IN_SCRATCHPADS) as BuiltInScratchpadKey[];

export function createFakeScratchpads(
  replay: (
    kind: string,
    id: string,
    owner: FakeOwner,
    input: unknown,
  ) => "new" | "replay" | "conflict",
  views: FakeScratchpadViews,
): FakeScratchpads {
  const pads = new Map<string, FakePadRow>();
  const notes: FakeNote[] = [];
  const revisions: FakeRevision[] = [];
  const builtInIds = new Map<string, string>();
  let seq = 0;

  const actorOf = (owner: FakeOwner): Actor =>
    owner.kind === "user"
      ? { kind: "user", userId: owner.userId }
      : { kind: "project_key", keyId: owner.keyId };
  const builtInId = (projectId: string, key: string) => {
    const name = `${projectId}/${key}`;
    let id = builtInIds.get(name);
    if (!id) {
      id = randomUUID();
      builtInIds.set(name, id);
    }
    return id;
  };
  const virtual = (projectId: string, key: BuiltInScratchpadKey) => {
    const builtIn = BUILT_IN_SCRATCHPADS[key];
    return {
      id: builtInId(projectId, key),
      projectId,
      key,
      kind: builtIn.kind,
      title: builtIn.title,
      purpose: builtIn.purpose,
      writable: builtIn.kind === "project_plan",
      revision: 0,
      pinned: true,
      pinnedPosition: null,
      archivedAt: null,
      createdBy: null,
      updatedBy: null,
      updatedSessionId: null,
      createdAt: null,
      updatedAt: null,
      body: null,
      links: [],
    };
  };
  const dto = (row: FakePadRow) => {
    const builtIn = row.kind === "project_plan" ? BUILT_IN_SCRATCHPADS["project-plan"] : null;
    return {
      ...row,
      title: builtIn?.title ?? row.title,
      purpose: builtIn?.purpose ?? row.purpose,
      writable: row.archivedAt === null,
      pinned: row.kind !== "custom" || row.pinnedPosition !== null,
    };
  };
  const summary = (pad: ReturnType<typeof dto> | ReturnType<typeof virtual>) => {
    const { body: _body, links: _links, ...rest } = pad;
    return rest;
  };
  const rowOf = (projectId: string, ref: string) =>
    [...pads.values()].find(
      (row) => row.projectId === projectId && (row.id === ref.toLowerCase() || row.key === ref),
    );
  const resolve = (projectId: string, ref: string) => {
    const key = BUILT_IN_KEYS.find(
      (candidate) => candidate === ref || builtInId(projectId, candidate) === ref.toLowerCase(),
    );
    const row = rowOf(projectId, key ?? ref);
    if (key && key !== "project-plan") return { key, row: undefined, pad: virtual(projectId, key) };
    if (row) return { key: row.key, row, pad: dto(row) };
    if (key) return { key, row: undefined, pad: virtual(projectId, key) };
    return undefined;
  };
  const viewOf = (projectId: string, key: string) => {
    if (key === "active-threads") return views.activeThreads(projectId);
    if (key === "project-plan") return views.projectPlan(projectId);
    if (key === "issues-backlog") return { kind: "issues_backlog", available: false };
    return null;
  };
  const page = <T>(items: T[], query: URLSearchParams) => {
    const limit = Number(query.get("limit") ?? 50);
    const offset = Number(query.get("cursor")?.slice(1) ?? 0);
    return {
      items: items.slice(offset, offset + limit),
      nextCursor: offset + limit < items.length ? `o${offset + limit}` : null,
    };
  };
  const renumber = (projectId: string, ordered: FakePadRow[]) => {
    ordered.forEach((row, index) => {
      row.pinnedPosition = index + 1;
    });
    for (const row of pads.values()) {
      if (row.projectId === projectId && !ordered.includes(row)) row.pinnedPosition = null;
    }
  };
  const pinned = (projectId: string) =>
    [...pads.values()]
      .filter((row) => row.projectId === projectId && row.pinnedPosition !== null)
      .sort((a, b) => (a.pinnedPosition ?? 0) - (b.pinnedPosition ?? 0));
  const record = (row: FakePadRow, change: FakeRevision["change"], owner: FakeOwner) => {
    revisions.push({
      scratchpadId: row.id,
      revision: row.revision,
      change,
      title: row.title,
      purpose: row.purpose,
      body: row.body,
      links: row.links,
      actor: actorOf(owner),
      actorSessionId: row.updatedSessionId,
      createdAt: row.updatedAt,
    });
  };

  const handle = (request: CoordinationRequest, response: ServerResponse): void | Promise<void> => {
    const { method, projectId, parts, query, body, owner } = request;
    const ok = (value: unknown) => sendJson(response, 200, value);
    const notFound = () => sendOrpcError(response, 404, "NOT_FOUND", "Scratchpad not found.");
    const conflict = (message: string) => sendOrpcError(response, 409, "CONFLICT", message);
    const badRequest = (message: string) => sendOrpcError(response, 400, "BAD_REQUEST", message);
    const sessionId = typeof body.sessionId === "string" ? body.sessionId : null;
    const linksOf = (value: unknown): Link[] | undefined => {
      if (!Array.isArray(value)) return undefined;
      const resolved: Link[] = [];
      for (const link of value as Link[]) {
        if (link.kind === "plan") {
          const found = views.planLink(projectId, String(link.planRef));
          if (!found) return undefined;
          resolved.push(found);
        } else resolved.push(link);
      }
      return resolved;
    };

    const [group, ref, sub] = parts;
    if (group === "briefing") {
      const plan = resolve(projectId, "project-plan");
      return ok({
        projectId,
        asOf: now(),
        projectPlan: { scratchpad: plan?.pad, view: views.projectPlan(projectId) },
        activeThreads: {
          scratchpad: virtual(projectId, "active-threads"),
          view: views.activeThreads(projectId),
        },
        issuesBacklog: {
          scratchpad: virtual(projectId, "issues-backlog"),
          view: { kind: "issues_backlog", available: false },
        },
        pinned: { items: pinned(projectId).map(dto), complete: true },
      });
    }

    if (ref === undefined && method === "GET") {
      const own = [...pads.values()].filter((row) => row.projectId === projectId);
      if (query.get("state") === "archived") {
        const archived = own
          .filter((row) => row.archivedAt !== null)
          .sort((a, b) => a.key.localeCompare(b.key));
        return ok(
          page(
            archived.map((row) => summary(dto(row))),
            query,
          ),
        );
      }
      const open = own.filter((row) => row.kind === "custom" && row.archivedAt === null);
      const items = [
        ...BUILT_IN_KEYS.map((key) => resolve(projectId, key)?.pad),
        ...pinned(projectId).map(dto),
        ...open
          .filter((row) => row.pinnedPosition === null)
          .sort((a, b) => a.key.localeCompare(b.key))
          .map(dto),
      ].map((pad) => summary(pad as ReturnType<typeof dto>));
      return ok(page(items, query));
    }

    if (ref === undefined && method === "POST") {
      const id = String(body.scratchpadId);
      const input = {
        key: body.key,
        title: body.title,
        purpose: body.purpose,
        body: body.body,
        links: body.links,
        pinned: body.pinned,
        sessionId,
      };
      const outcome = replay("scratchpad", id, owner, input);
      if (outcome === "conflict") return conflict("The id is already used for another request.");
      if (outcome === "replay") {
        const row = pads.get(id);
        if (!row || row.projectId !== projectId) return notFound();
        return ok({ scratchpad: dto(row), created: false });
      }
      if (rowOf(projectId, String(body.key))) {
        return conflict(`The key ${String(body.key)} is already used in this Project.`);
      }
      const links = linksOf(body.links ?? []);
      if (!links) return sendOrpcError(response, 404, "NOT_FOUND", "Linked Plan not found.");
      const at = now();
      const row: FakePadRow = {
        id,
        projectId,
        key: String(body.key),
        kind: "custom",
        title: String(body.title),
        purpose: typeof body.purpose === "string" ? body.purpose : null,
        body: typeof body.body === "string" ? body.body : null,
        links,
        revision: 1,
        pinnedPosition: null,
        archivedAt: null,
        createdBy: actorOf(owner),
        updatedBy: actorOf(owner),
        updatedSessionId: sessionId,
        createdAt: at,
        updatedAt: at,
      };
      pads.set(id, row);
      if (body.pinned === true) renumber(projectId, [...pinned(projectId), row]);
      record(row, "created", owner);
      return ok({ scratchpad: dto(row), created: true });
    }

    const found = resolve(projectId, String(ref));
    if (!found) return notFound();
    const readOnly = () =>
      badRequest(`${found.key} is a built-in scratchpad and does not take this change.`);

    if (sub === undefined && method === "GET") {
      return ok({ scratchpad: found.pad, view: viewOf(projectId, found.key) });
    }

    if (sub === "notes" && method === "GET") {
      const own = found.row
        ? notes.filter((note) => note.scratchpadId === found.row?.id).reverse()
        : [];
      return ok(page(own, query));
    }

    if (sub === "revisions" && method === "GET") {
      const own = found.row
        ? revisions.filter((entry) => entry.scratchpadId === found.row?.id).reverse()
        : [];
      return ok(page(own, query));
    }

    if (found.key === "active-threads" || found.key === "issues-backlog") return readOnly();
    let row = found.row;
    if (row?.archivedAt) {
      if (sub === "archive") return ok({ scratchpad: dto(row), changed: false });
      return conflict(`Scratchpad ${row.key} is archived and accepts no changes.`);
    }

    if (sub === "notes" && method === "POST") {
      const noteId = String(body.noteId);
      const outcome = replay("scratchpad_note", noteId, owner, {
        ref: found.key,
        text: body.text,
        links: body.links,
        sessionId,
      });
      if (outcome === "conflict") return conflict("The id is already used for another request.");
      if (outcome === "replay") {
        const note = notes.find((candidate) => candidate.id === noteId);
        return note ? ok({ note, created: false }) : notFound();
      }
      const links = linksOf(body.links ?? []);
      if (!links) return sendOrpcError(response, 404, "NOT_FOUND", "Linked Plan not found.");
      if (!row) row = materialize(projectId, owner, sessionId, 0);
      seq += 1;
      const note: FakeNote = {
        id: noteId,
        projectId,
        scratchpadId: row.id,
        seq: String(seq),
        text: String(body.text),
        links,
        actor: actorOf(owner),
        actorSessionId: sessionId,
        createdAt: now(),
      };
      notes.push(note);
      return ok({ note, created: true });
    }

    if (sub === "pin" || sub === "archive") {
      if (row?.kind !== "custom") return readOnly();
    }

    if (sub === "pin") {
      const before = row?.pinnedPosition ?? null;
      const others = pinned(projectId).filter((candidate) => candidate !== row);
      if (body.pinned === true) {
        if (before === null && others.length >= 10) return conflict("10 scratchpads are pinned.");
        const position = typeof body.position === "number" ? body.position : others.length + 1;
        others.splice(Math.min(position, others.length + 1) - 1, 0, row as FakePadRow);
      }
      renumber(projectId, others);
      return ok({
        scratchpad: dto(row as FakePadRow),
        changed: before !== (row as FakePadRow).pinnedPosition,
      });
    }

    const current = row?.revision ?? 0;
    if (body.expectedRevision !== current) {
      return conflict(
        `Scratchpad ${found.key} is at revision ${current}, not ${String(body.expectedRevision)}. Read it again (hivemind pad show ${found.key}) and retry with expected revision ${current}.`,
      );
    }

    if (sub === "archive") {
      const target = row as FakePadRow;
      target.revision += 1;
      target.archivedAt = now();
      target.updatedAt = target.archivedAt;
      target.updatedBy = actorOf(owner);
      target.updatedSessionId = sessionId;
      renumber(
        projectId,
        pinned(projectId).filter((candidate) => candidate !== target),
      );
      record(target, "archived", owner);
      return ok({ scratchpad: dto(target), changed: true });
    }

    if (sub === undefined && method === "PATCH") {
      if (
        found.key === "project-plan" &&
        (body.title !== undefined || body.purpose !== undefined)
      ) {
        return badRequest("The Project plan's title and purpose are fixed.");
      }
      const links = body.links === undefined ? undefined : linksOf(body.links);
      if (body.links !== undefined && !links) {
        return sendOrpcError(response, 404, "NOT_FOUND", "Linked Plan not found.");
      }
      const target = row ?? materialize(projectId, owner, sessionId, 0);
      const next = {
        title: typeof body.title === "string" ? body.title : target.title,
        purpose: body.purpose === undefined ? target.purpose : (body.purpose as string | null),
        body: body.body === undefined ? target.body : (body.body as string | null),
        links: links ?? target.links,
      };
      const same =
        next.title === target.title &&
        next.purpose === target.purpose &&
        next.body === target.body &&
        JSON.stringify(next.links) === JSON.stringify(target.links);
      if (same) return ok({ scratchpad: dto(target), changed: false });
      Object.assign(target, next, {
        revision: target.revision + 1,
        updatedAt: now(),
        updatedBy: actorOf(owner),
        updatedSessionId: sessionId,
      });
      record(target, "edited", owner);
      return ok({ scratchpad: dto(target), changed: true });
    }

    return sendOrpcError(response, 404, "NOT_FOUND", "Not found.");
  };

  function materialize(
    projectId: string,
    owner: FakeOwner,
    sessionId: string | null,
    revision: number,
  ): FakePadRow {
    const at = now();
    const row: FakePadRow = {
      id: builtInId(projectId, "project-plan"),
      projectId,
      key: "project-plan",
      kind: "project_plan",
      title: BUILT_IN_SCRATCHPADS["project-plan"].title,
      purpose: null,
      body: null,
      links: [],
      revision,
      pinnedPosition: null,
      archivedAt: null,
      createdBy: actorOf(owner),
      updatedBy: actorOf(owner),
      updatedSessionId: sessionId,
      createdAt: at,
      updatedAt: at,
    };
    pads.set(row.id, row);
    return row;
  }

  return { pads, notes, handle };
}
