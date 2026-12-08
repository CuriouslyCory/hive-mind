---
status: accepted
date: 2026-12-08
---

# Coordination implementation decisions

## Context

The decisions below were recorded as code comments in the coordination code (`packages/db`, the Session routes in `apps/web` and the CLI's coordination commands) until [ADR-0020](0020-no-code-comments.md) banned comments. This ADR collects them so they sit with the other ADRs. They extend ADR-0014 (Session ownership, the per-Project lock, Events and lifecycle) and the Scope and collection rules of [#12](https://github.com/CuriouslyCory/hive-mind/issues/12), and touch ADR-0010 only where the feed shares the read snapshot. [#1](https://github.com/CuriouslyCory/hive-mind/issues/1) is the stack issue.

## Decision

### Transactions and database time (`packages/db/src/coordination.ts`)

- `CoordinationContext.now` is `clock_timestamp()` read once after the Project lock is acquired, truncated to milliseconds so it round-trips through a JavaScript `Date` exactly. A coordination transaction uses it for every timestamp it writes or compares, never `now()` (the transaction start, before the lock wait) or the application clock.
- `withCoordinationLock` relies on the default READ COMMITTED isolation: each statement after the lock wait sees what earlier lock holders committed, whereas a REPEATABLE READ snapshot would predate the wait. It takes the client, not a transaction, so the lock is held only for this unit of work.
- `withCoordinationRead` runs status, list and show reads in one REPEATABLE READ, READ ONLY transaction whose first statement reads database `now`, so the data and `now` come from one snapshot and a claim or end committed between two statements cannot mix states. READ ONLY makes Postgres refuse any write, because expired state is reconciled only by mutations and the sweep (ADR-0014).
- `withReadSnapshot`, the transaction under `withCoordinationRead` and `withFeedSnapshot`, relies on REPEATABLE READ taking its snapshot at the first statement, so a caller reads first whatever must agree with the data (database `now`, or the feed horizon of ADR-0010). It takes the client, not a transaction, so the snapshot lasts only as long as the callback.
- `allocatePlanNumber` increments `project.next_plan_number` in raw SQL rather than a Drizzle `update()`, so the Project's `updated_at`, which its DTO shows, does not change when a Plan is created. A rolled-back transaction gives the number back.

### Creation replay (`packages/db/src/creation.ts`, `fingerprint.ts`, `plan.ts`)

- `judge` compares the stored record's Project before anything else, so a UUID used in another Project always answers `not_found` and nothing about that record (principal, fingerprint, kind) shapes the answer.
- `createOnce` runs inside the coordination lock and before anything a replay must not consume, such as a Plan number. Its `create` callback runs in a savepoint, because the Project lock does not stop another Project from inserting the same UUID: the primary-key violation rolls back the savepoint (with any Event written) and the UUID is looked up again, which then answers `not_found`.
- `creationFingerprint` hashes the canonical JSON of every field that defines what was asked for, including the target (such as the Plan a Task is added to), and never the principal, which is stored and compared separately.
- `Outcome` and `returningOutcome` end a coordination transaction early by throwing the outcome, so the transaction (and, inside `createOnce`, its savepoint) rolls back and nothing written so far is kept; `returningOutcome` turns it back into a returned value.
- `writePlanEventOnce`, shared by `appendPlanLog` and `recordPlanDecision`, fingerprints a Plan Event as the Plan id, the payload's fields and the actor Session, so a Plan log entry's fingerprint stays `{ planId, message, sessionId }`. Changing that shape would make retries of entries already stored answer conflict.
- `addTask`, `createPlan` and `writePlanEventOnce` check only the actor Session's existence and ownership before the replay lookup. The checks a closed record fails (the actor Session ended or abandoned, and for `addTask` the Plan done or abandoned) run inside `createOnce`'s callback, so a retry of a creation that already succeeded returns the record even if the Plan or Session has closed since.

### Plan references (`packages/contract/src/plan.ts`)

- `planRefSchema` accepts a Plan key (`PLAN-12`) or a UUID. The server resolves a key within the request path's Project before using the UUID, so a Plan key never reaches another Project's Plan.

### Session lifecycle and claims (`packages/db/src/session.ts`, `lifecycle.ts`, `task-claims.ts`, `status.ts`)

- The lifecycle functions in `session.ts` (`startSession`, `updateSession`, `attachSession`, `heartbeatSession`, `endSession`) do not authenticate, check Project visibility or validate input bounds; `apps/web` does that before calling. They check Session ownership and state only, and return plain outcomes (`not_found`, `forbidden`, `conflict`) that the web layer maps to 404, 403 or 404, and 409, so `@hivemind/db` stays free of HTTP and contract concerns.
- `updateSession` refuses a status change on an effectively stale Session with a conflict. A status change is not a heartbeat: storing `active` or `idle` over a swept `stale` would make the next sweep record the same stale crossing, and its Event, again. The Session must heartbeat first.
- `heartbeatSession` releases the Session's expired claims (`lease_expired`) on every heartbeat, not only when the Session was stale, because a claim taken shortly before a missed renewal can expire while its Session is still live; renewing only unexpired leases then never revives an expired one.
- `materializeSessionStatus` (`lifecycle.ts`) writes both `session.status_changed` Events, to stale and then to abandoned, each effective at its threshold, when a Session skips the stored stale step, so a Session's history reads the same whether or not a sweep ran in between.
- `releaseClaims` (`lifecycle.ts`) records a claim whose lease has already expired at `now` as `lease_expired` by `system`, effective when the lease ran out, whatever reason and actor the caller passed; only unexpired claims get the caller's reason and actor. Task progress (status, block reason) is kept.
- `taskAction` (`task-claims.ts`) reads the Task's view (Plan number, usable claim) in the same locked transaction as the action, at the action's `now`, so the answer shows exactly the state the action left, not a later state another request produced.
- `releaseTask` (`task-claims.ts`) recognizes the no-op cases (an unclaimed Task, or one whose only claim lapsed and belongs to another Session) before checking the caller's liveness, so a retried release succeeds even if the Session has since gone stale. Only a live claim of another Session is a conflict.
- `sessionViews` (`status.ts`) reads attached Plan numbers in a separate query after the Sessions. That is safe only because a Plan's number never changes once allocated, so the separate read cannot disagree with the Session it decorates.
- `agentSession`'s machine and git metadata (`machine`, `gitBranch`, `gitCommit`, `worktreePath` in `packages/db/src/schema/coordination.ts`) is null when the client could not determine it, for example outside a git worktree. Writers never store a guessed or default value.

### Sweep (`packages/db/src/sweep.ts`)

- `sweepProject` spends one claim-release budget (`SweepOptions.sessionBatch`) on every claim a Project transaction releases, abandoned Sessions' and expired leases' together, so the transaction's size and how long it holds the Project lock stay bounded however many claims each Session held.
- `sweepProject` stops before materializing a Session once that budget is spent, rather than marking it abandoned without releasing its claims. The Session stays due, so a later invocation transitions it and releases its claims together, with the `session_abandoned` reason intact.

### Scope matching (`packages/db/src/scope.ts`)

- The module is pure and dependency-free, so the same matcher runs in tests, request handlers and the sweep. Declared patterns treat dotfiles as ordinary (`*` matches `.env`, `**` crosses `.git`, as git's wildmatch without `FNM_PERIOD`), because for overlap detection the broader match is the safe one.
- `normalizeTouchedPath` treats a touched path as literal (`*`, `?`, newline and backslash are ordinary characters) and accepts raw bytes or a string. A string with a lone surrogate is how invalid UTF-8 from git arrives through JSON, so it is classified as unrepresentable (coverage incomplete), not invalid.
- `intersect` runs a DFA for the normalized-path rule in lockstep with both patterns, so the search accepts only normalized paths. Rejecting an invalid shortest witness after the search was rejected: it could hide a longer valid witness and report overlapping patterns as disjoint.
- `otherCodePoint` picks one code point absent from both patterns' literal alphabets. Every such code point moves both patterns and the path DFA identically (only `?`, `*` and `**` accept it), so the search tries that one in place of all of them.

### Scopes and touched-path collections (`packages/db/src/scope-store.ts`, `packages/contract/src/scope.ts`, `apps/web/src/server/api/sessions.ts`, `apps/cli/src/collection.ts`)

- `removeSessionScopeInputSchema`: removing a touched Scope is `CONFLICT`, because touched paths are evidence of a Session's work and stay for the Session's life. Only declared Scopes can be removed; an unknown Scope id is a no-op (`removed: false`).
- A heartbeat opens a collection and returns its UUID; the client then registers the manifest, uploads the batches and finalizes in separate requests, outside any server transaction, so no lock is held during a client upload. Every collection route requires the caller's own live Session and its current collection (an older one is `CONFLICT`), and an identical replay of an accepted step is a no-op.
- `heartbeatSession` in `apps/web/src/server/api/sessions.ts` opens the new collection under a UUID generated by the server on every call, so a delayed or repeated heartbeat can never resume an older collection. Only the collection routes, given that collection's UUID, resume an unfinished one.
- The CLI (`apps/cli/src/collection.ts`) derives every upload input (manifest, batches, content hash) deterministically from the touched-path selection and never retries, because no step runs inside a server transaction. Rerunning it for the same collection (`session heartbeat --collection-id`) then replays accepted steps as no-ops.
- `uploadCollectionBatch` refuses a batch containing a path that cannot be stored as written (invalid UTF-8, over 256 bytes) with `unrepresentable_paths`, yet commits the Session's sticky `scope_history_incomplete` with that refusal. Paths beyond the touched-Scope limit are likewise reported and mark coverage incomplete; nothing is dropped silently.
- `finalizeCollection` sets `collection_complete` only for the Session's current collection, after every batch arrived and the manifest recomputed from stored receipts matches the registered one. Finalizing an older collection is a conflict, so a delayed finalize never marks a newer collection complete.
- `agentSession.collectionOmittedPathCount` (paths the client registered as not uploadable) is written with the other manifest columns and read only while `collection_path_count` is set, so starting a new collection, which clears the manifest, need not clear it. Any omission loses touched-path coverage for good.
- `listScopes` pages by `(created_at, id)`, and its cursor round-trips `created_at` through a JavaScript `Date`. That relies on Scope timestamps having millisecond precision, which holds because `scope-store.ts` writes `created_at` from the transaction's millisecond-truncated `now`, never a database default.

### CLI creates (`apps/cli/src/commands/coordination.ts`)

- `createWithRecovery` follows `docs/cli.md` → Lost answers and retries. An unexpected exception during a create also becomes the shell's `INTERNAL_ERROR` with the recovery hint, so the generated id reaches stderr in every mode and is never lost.

## Consequences

- Changing a listed behaviour means updating this ADR in the same PR; a change that contradicts ADR-0014 needs a new ADR that supersedes it.
- Timestamps written by coordination code must keep millisecond precision and come from `now`: the cursors of `listScopes` and the round-trip of `CoordinationContext.now` depend on it.
- Isolation levels are part of the design: `withCoordinationLock` must stay READ COMMITTED and `withReadSnapshot` REPEATABLE READ, READ ONLY, each given the client rather than a transaction.
- Creation fingerprints are stored. Changing which fields `creationFingerprint` hashes for an existing kind turns retries of records already stored into conflicts.
- The Scope matcher must stay pure, so the sweep, handlers and tests keep computing identical overlaps.
