---
status: proposed
date: 2026-12-15
---

# Project scratchpads

## Context

Agents that pick up a Project need its overall plan and its live work in one read, and a place to leave shared notes between Sessions. Plans hold units of work, not the Project's goals and priorities, and `hivemind status` shows live work but nothing written down. [#57](https://github.com/CuriouslyCory/hive-mind/issues/57), part of [#1](https://github.com/CuriouslyCory/hive-mind/issues/1), asks for built-in and custom scratchpads through the API and the CLI.

The constraints:

- Every mutation runs under the Project lock and writes its Events in the same transaction, with creation replay (ADR-0014).
- Released CLIs depend on the `/api/v1` routes and envelopes pinned in `packages/contract/test/fixtures/v1/` (ADR-0009). A build that does not know an Event type returns it as `event.unavailable` (ADR-0015).
- Request bodies are at most 16 KiB and CLI responses at most 4 MiB; outputs are strict schemas, and the CLI parses them leniently (ADR-0025).
- Sessions have no thread reference yet ([#53](https://github.com/CuriouslyCory/hive-mind/issues/53)), and the issue backlog is a separate ticket ([#58](https://github.com/CuriouslyCory/hive-mind/issues/58)).
- The dev tracker and its tables stay separate from Project data (ADR-0031).

## Decision

### Built-in and custom scratchpads

- Every Project has three built-in scratchpads, `active-threads`, `project-plan` and `issues-backlog`, without setup or a migration that touches existing Projects. Their ids are UUIDv5 values of the Project id and the key, so they are stable and need no row. Because anyone can compute them, a custom scratchpad's creation id must not be a version 5 UUID; otherwise a member of one Project could take another Project's built-in id before its row exists.
- `active-threads` and `issues-backlog` never have a row. `active-threads` is derived when read: live Sessions (at most 20) with their claims (at most 10 each), declared Scopes and touched-path count, and the 10 most recent handoffs (ended or abandoned Sessions). Liveness comes from ADR-0014's database-time rules, so an expired Session leaves the view without a write. Threads are grouped by Session, with `groupBy: "session"`, until #53 gives Sessions a thread. `issues-backlog` answers `available: false` until #58.
- `project-plan` gets a row, with its built-in id, on its first edit or note. Its title and purpose are fixed. Its body is the narrative overview; the rollup (active, paused and draft Plans, blocked Tasks in open Plans, and the 10 most recent `plan.decision_recorded` Events) is read beside it and never written into it.
- Built-ins cannot be pinned or archived, are always in the briefing, and their keys cannot be used for custom scratchpads.
- A custom scratchpad has a key (lowercase words joined by hyphens, at most 48 characters, never shaped like a UUID so that a reference is unambiguously an id or a key), a title, an optional purpose, a markdown body, links and notes. The key never changes and is never reused in its Project, archived scratchpads included. The title can be renamed; the id stays.
- `GET /projects/{id}/briefing` returns `project-plan` with its rollup, `active-threads`, `issues-backlog` and the pinned scratchpads (at most 10) from one REPEATABLE READ snapshot. `hivemind briefing` prints it.

### Revisions, notes and concurrency

- Each edit and the archive raise the revision and store the full title, purpose, body and links in `scratchpad_revision`. Edit and archive require `expectedRevision`. A different current revision answers `CONFLICT` naming it and `hivemind pad show <key>` as the reread path, and writes nothing, no Event included. An edit that changes nothing answers `changed: false` without an Event.
- Pinning changes no content, so it takes no expected revision and does not raise the revision. Pinned positions stay dense from 1, and pinning at a position moves the others down.
- Notes go to `scratchpad_note`, ordered by a global sequence. Each note has a client UUID and uses creation replay, so a retried note is stored once and concurrent distinct notes are all kept.
- An archived scratchpad refuses edits, notes and pins with `CONFLICT`, but its body, notes and revisions stay readable and `?state=archived` lists it.

### Links and access

- Links are Plans (`PLAN-N` or id), Tasks, Sessions and http(s) URLs of printable ASCII without credentials. Plan, Task and Session links are resolved inside the Project when written and stored with their ids, so a link to another Project's record answers `NOT_FOUND` as an absent one does, and reads never reach another Project.
- Project keys get `scratchpad:read` and `scratchpad:write`. This extends ADR-0014's fixed list, as ADR-0017 did; every Project key gets both, including keys issued before this change. Reading `active-threads`, `project-plan` or the briefing also needs the read permissions of what they show (`plan:read`, `task:read`, `session:read`, `scope:read` and `event:read`), which every key already holds.
- Scratchpad text is data written by people and agents (AGENTS.md, Untrusted content). The CLI escapes terminal control characters in it as in all server text.

### Limits

- Title 120 characters, purpose 280, body 8 KiB, note 4 KiB, 8 links per write, URLs 512 characters, 100 open custom scratchpads and 10 pinned per Project. The largest body without JSON escapes fits the 16 KiB request limit; a body that escaping pushes past it gets `PAYLOAD_TOO_LARGE`, as Plan bodies do.
- The views are bounded lists with `complete` flags, and the active-threads view holds at most 20 Sessions across all threads, so the largest briefing stays under the CLI's 4 MiB response limit.

### Events

- `scratchpad.created`, `scratchpad.updated` (the changed field names and the new revision), `scratchpad.pin_changed`, `scratchpad.archived` and `scratchpad.note_appended` carry ids, the key and numbers, never the body or note text. They are written in the transaction of the change. The dashboard's Event stream describes them and does not refresh Plan pages for them.

## Consequences

- One CLI call shows the Project's plan, its live work and its pinned scratchpads.
- The schema change adds three tables and changes no existing one, so the deployment before it runs on the new schema. If it is rolled back, that build returns the `scratchpad.*` Events as `event.unavailable` (ADR-0015), and the new routes answer 404 until the change is deployed again.
- The `/api/v1` routes and the `pad` and `briefing` envelopes are pinned in `packages/contract/test/fixtures/v1/`, so later changes may only add fields.
- Scratchpad rows and revisions are kept forever; retention is M7 work.
- Verified by tests: two Projects with the same keys keep their own content and pins, and another Project's ids and links answer 404; of two racing edits at one revision one wins and the other writes no Event; concurrent notes are all kept and a retried note is stored once; archived history stays readable.

## Alternatives considered

- **Seeding built-in rows for every Project:** a data migration for existing Projects and a creation hook for new ones, for scratchpads that mostly have no content.
- **Storing the rollup in the Project plan's body:** automatic writes would race people's edits and fill its revision history.
- **Notes as Events:** notes would count against the Event payload limit and mix into the Project's activity feed; a table keeps them paged per scratchpad.
- **Last write wins for edits:** a concurrent edit would silently replace another agent's text.
