---
status: accepted
date: 2026-12-08
---

# Dev tracker implementation decisions

## Context

The dev tracker (`/tracker`, the `pnpm tracker` CLI and `@hivemind/tracker`) is described in `docs/tracker.md`. The decisions below about how it is built were recorded as code comments until [ADR-0020](0020-no-code-comments.md) banned comments; this ADR collects them so they sit with the other ADRs. No earlier ADR covers the tracker. It builds on ADR-0003's rule that request-time checks run inside Suspense, and on ADR-0019, which puts the tracker in the app shell. [#1](https://github.com/CuriouslyCory/hive-mind/issues/1) is the stack issue.

## Decision

### Storage and rules (`packages/db/src/schema/tracker.ts`, `packages/tracker`)

- The `tracker_*` tables have no `project_id` and their writes record no Event, because the rows describe development of this repository, not Project data. Every write goes through `@hivemind/tracker`, which holds the rules; the tables' check constraints hold only the invariants a buggy writer could otherwise break.
- `runTrackerCommand` and `runTrackerBatch` (`packages/tracker/src/store.ts`) are the only write paths, for the page's server action and the CLI alike, so the rules live in one place. `runTrackerCommand` checks the command name at runtime, not only through its TypeScript type, because the server action receives the name from the browser.
- `updated_at` is stored at millisecond precision (`nowMs`), the precision of a JavaScript `Date` and of the ISO string a caller holds, and every update moves it forward by at least a millisecond (`nextUpdatedAt`), so two writes never leave the same value. Optimistic concurrency (`docs/tracker.md` → Concurrent edits) then works by putting the caller's `updatedAt` in the write's `WHERE` clause (`unchangedSince`).
- `saveBlogIdea` also puts the status its rules were checked against in the update's `WHERE` clause, so a publish that commits between the read and the write is never overwritten, even when the caller sent no `updatedAt`.
- `deletePhase` reads the phase `FOR UPDATE` before counting its issues, and `saveIssue` reads the target phase `FOR KEY SHARE` (`findPhase`), so an issue added concurrently waits for the delete and then fails its foreign key instead of slipping in after the count.
- `saveStep` treats a step with the same key committed after its duplicate check like one the check found: the insert uses `onConflictDoNothing` on `(issue_id, key)` and the update maps the unique-constraint violation, so both are refused as a duplicate-key `rule` error rather than an internal error.
- `text` in `packages/tracker/src/input.ts` refuses strings containing NUL (U+0000), because Postgres rejects NUL in a text column; without the check the write would fail as an `internal` error instead of an `input` error.
- The snapshot types (`packages/tracker/src/types.ts`) carry every timestamp as an ISO 8601 string and every date as `YYYY-MM-DD`, so a snapshot survives JSON (the CLI) and the server/client boundary unchanged, and a row's `updatedAt` can be sent back as is with an update or delete.

### The tracker CLI (`packages/tracker/src/cli.ts`)

- Node runs the CLI directly with type stripping, without a build, so it and every module it imports (`store.ts` included) use only erasable TypeScript syntax and import `@hivemind/db/schema`, never `@hivemind/db`'s root, whose modules use syntax Node cannot strip. `packages/tracker/test/cli.test.ts` runs the CLI the same way to prove its imports load without a build.
- `describeFailure` prints only the message and code of an unexpected error and of up to three levels of its causes (a batch wraps Drizzle's error, which wraps pg's), never the error objects, because pg errors can carry connection parameters, including the database password.
- The pool (`db()`) registers a no-op `error` listener, because pg reports a connection the server closed while idle as a pool `error` event, which crashes the process when nothing listens; the next query reports the failure instead.

### Access and server actions (`apps/web/src/app/(app)/tracker`, `apps/web/src/server`)

- `TrackerPage` checks `process.env.NODE_ENV` outside Suspense. NODE_ENV is inlined at build time, so a production build prerenders the 404 with its status, whereas a check inside Suspense would stream a 200 first. The host and login session checks, `?tab=` and the snapshot stay request-time reads inside Suspense.
- `requireTrackerAccess` (`apps/web/src/server/tracker-access.ts`) is called by both the page and `runTrackerAction` (`actions.ts`), because a Next.js server action is a public POST endpoint reachable without the page and cannot rely on the page's gate having run. Input validation is left to `@hivemind/tracker`.
- `executeTrackerAction` (`apps/web/src/server/tracker-action.ts`) returns a `TrackerError`'s message unchanged, because those are refusals written for the person at the page (invalid input, a conflict, a broken rule). Any other error is logged on the server and answered with the generic `TRACKER_ACTION_FAILED`, so internal details never reach the browser.

### The page's client side (`apps/web/src/app/(app)/tracker/_components`)

- `TrackerWorkspace` keeps every tab rendered (hidden when not selected) so an open form survives a tab switch, and writes the selected tab to `?tab=` with `history.replaceState`, which Next.js syncs with its router, so a reload or `router.refresh()` keeps the tab without a server round trip on each switch.
- The form helpers in `shared.tsx` (`formNumber`, `parsePrNumbers`) turn empty or malformed input into `NaN` rather than a default, so `@hivemind/tracker`'s validation rejects it and names the field by path. The client does no validation of its own.
- `blog-tab.tsx` sends a locked (published) idea's stored title, pitch, notes and PR numbers instead of reading them from the form, because disabled fields are not included in the submitted `FormData`.
- `ConfirmButton` (`shared.tsx`) confirms an irreversible action in place rather than in a dialog, and marks its confirm button `aria-disabled` (not `disabled`) while the action runs, so a double click sends the action once and the button keeps keyboard focus.
- `BacklogTab` tracks the last focused control, because a refresh can remove it (completing an issue's last step while completed issues are hidden removes its checkbox). When focus would fall to `<body>`, it moves to the Up next heading, which names the following step.
- `copyText` (`runner.tsx`) falls back to a hidden textarea and `execCommand("copy")` when the Clipboard API is missing or refused, because `next dev` reached over plain http by a host name other than localhost is not a secure context and has no `navigator.clipboard`.
- `useTrackerRunner` (`runner.tsx`) clears the status line and sets it again 100 ms later when the same message repeats, because an `aria-live` region announces only a change of its text, so copying the same prompt twice would otherwise be silent.

## Consequences

- Changing a listed behaviour means updating this ADR, and `docs/tracker.md` when the behaviour is user-visible.
- Any module the tracker CLI imports must stay loadable under Node's type stripping; `cli.test.ts` fails otherwise.
- New tracker writes go through `runTrackerCommand` or `runTrackerBatch` and use `nowMs`/`nextUpdatedAt`, or optimistic concurrency stops being reliable.
- A new tracker page control that can disappear on refresh, or a new status message, has to keep the focus and announcement rules above.
