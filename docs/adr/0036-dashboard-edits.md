---
status: proposed
date: 2026-12-15
---

# Dashboard edits to the Project plan, scratchpads and backlog

## Context

The dashboard was read-only: Plans, Tasks, claims and Sessions changed only through the CLI and `/api/v1` (ADR-0014). [#62](https://github.com/CuriouslyCory/hive-mind/issues/62), part of [#1](https://github.com/CuriouslyCory/hive-mind/issues/1), asks for people to edit the Project plan overview and custom scratchpads, add notes, review backlog priority and record gate decisions in the browser, with conflict recovery. The rules these writes must keep:

- Every coordination write takes the Project lock, rechecks access and writes its Events in the same transaction (ADR-0014).
- Scratchpad edits are replaced only at an expected revision, and notes are replayed by their id (ADR-0032).
- Only a User resolves a gate, and the backlog is changed at an expected revision (ADR-0033).
- The browser holds a login session cookie and no token (ADR-0010's cookie stream route mounts no mutation).

## Decision

- The dashboard writes through Next.js Server Functions in `apps/web/src/app/(app)/projects/[projectId]/actions.ts`. Each one reads the login session with the cookie cache disabled and calls the same `@hivemind/db` writer the `/api/v1` route calls (`updateScratchpad`, `appendScratchpadNote`, `changeBacklog`) with the User as principal. The writer's lock and `recheckProjectAccess` are the authorization; no new route, procedure, contract schema or Event type is added.
- Dashboard writes carry no Session. They are attributed to the User, like `hivemind pad edit` run without `HIVEMIND_SESSION`.
- The dashboard accepts only these changes: the Project plan overview's body; a custom scratchpad's title, purpose and body; appending a note to either; and the backlog operations `move`, `githubReviewed` and `resolve`. Creating, pinning and archiving scratchpads, and every other backlog operation, stay in the CLI.
- Input is validated with the contract's schemas before the writer runs. A failure is returned as a value (`denied`, `invalid`, `conflict` or a generic `error`) so the browser keeps the User's draft; a database error is logged and never shown.
- A stale scratchpad edit returns the current revision's title, purpose and body. The editor keeps the draft and offers to save it over that revision or discard it. A revision that arrives while editing is announced before saving. A stale backlog change refreshes the page and asks the User to check and retry, since a queue change can make the operation meaningless.
- A note form keeps its note id until the note is stored, so retrying after a lost answer stores it once.
- After a successful write the Server Function calls `refresh()`; other open pages converge through the Project's Event stream as for any other write.

## Consequences

- People can maintain the Project plan and scratchpads and approve gates without a CLI login, and every change is still an attributed Event and revision.
- A User's browser and an agent using the same User login are the same principal, as ADR-0033 already says for approval: keep User credentials away from unattended agents when approval must be separate.
- Server Functions are reachable by any signed-in User who has the page's action id; they authorize per call exactly as the API does, so a foreign or absent Project, scratchpad or entry is refused like an absent one.
- Verified by `apps/web/test/board-dashboard.test.ts` (conflict and recovery, note replay, isolation of two Projects with the same scratchpad key, refused operations, non-Members) and `apps/web/test/e2e/board-live.spec.ts` (two browsers and the API converging, revoked access).

## Alternatives considered

- **Calling `/api/v1` from the browser:** it would need a bearer token in JavaScript, which ADR-0010 avoids.
- **Mounting the mutation procedures on the cookie route:** a cookie would then authorize mutations on a route that is otherwise GET-only, and would need CSRF protection that Server Functions already apply.
- **Last write wins for the overview:** a concurrent edit would silently replace another person's or agent's text (ADR-0032).
