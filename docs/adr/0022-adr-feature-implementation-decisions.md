---
status: accepted
date: 2026-12-08
---

# ADR feature implementation decisions

## Context

The decisions below were recorded as code comments in the ADR parser, the `hivemind adr` commands, the ADR routes and `@hivemind/db`'s ADR module, until [ADR-0020](0020-no-code-comments.md) banned comments. This ADR collects them so they sit with the other ADRs. It extends ADR-0001 (the ADR file format) and ADR-0017 (ADR reservations and ADR sync), under the stack decisions in [#1](https://github.com/CuriouslyCory/hive-mind/issues/1).

## Decision

### Parser (`packages/contract/src/adr.ts`)

- `MAX_ADR_TITLE_LENGTH` (200) is measured in UTF-16 code units, the unit Zod's `.max()` counts, so the parser's title check and `adrTitleSchema` accept exactly the same titles.
- `decodeAdr` decodes bytes with `TextDecoder(..., { ignoreBOM: true })`, so a leading BOM stays in the text and is removed by the same code as for a string input; byte and string inputs parse identically. `adr sync` (`apps/cli/src/commands/adr.ts`) decodes the same way and uploads each file's exact text, BOM included, so the server hashes the same bytes the CLI hashed and the sha256 addresses match.
- `controlCharacterIndex` rejects every C0, DEL and C1 control character except tab, LF and CR, matching `markdownSchema` in `common.ts`. Postgres `text` cannot store NUL, a terminal would act on the others when the CLI prints them, and JSON encoders escape C0 controls (and some escape C1 controls) as 6-byte `\uXXXX` sequences, which could make a 64 KiB file outgrow one upload request (`MAX_ADR_UPLOAD_BODY_BYTES` in `adr-api.ts`).
- `opensFence` follows CommonMark: a backtick fence whose info string contains a backtick is not a fence. `atxHeading` strips an optional closing sequence of `#`s only when a space or tab precedes it. The parser must find the H1 and H2s exactly where a CommonMark renderer does, so an ADR's title matches what a reader sees and a heading inside a mis-detected code block is never read.
- `isBlankTitle` uses `String.prototype.trim()`, the same test as `nameSchema` in `common.ts` and `storeAdrContents` in `packages/db/src/adr.ts`, so Unicode spaces such as U+3000 and U+FEFF count as blank, not only the spaces and tabs a heading is trimmed of. Every layer rejects the same blank titles.
- `supersedesCycles` runs Tarjan's strongly connected components algorithm iteratively, with an explicit work stack, so a long supersedes chain cannot overflow the call stack.
- `renderAdrTemplate` returns errors instead of a file whose H1 would not parse back to the same title (empty, too long, a control character, leading or trailing spaces or `#`s). `newAdrTitleSchema` in `adr-api.ts` relies on it, so a reserved title always matches the file `adr new` writes.
- `rewriteAdrFrontmatter` (used by `adr status` and `adr supersede`) writes the frontmatter canonically (LF, no BOM) and keeps every byte after the original closing `---`, so a CRLF file keeps CRLF in its body. Rewriting the body's line endings would make a status change look like a whole-file edit in review.

### API contract (`packages/contract/src/adr-api.ts`)

- An ADR's `commitSha` in `adrSummaryShape` is the synced commit at which that ADR's content last changed, not the Project's last synced commit; `planSync` in `packages/db/src/adr.ts` keeps the old value when a sync leaves the content unchanged.
- An ADR's `syncedAt` is when an ADR sync last changed that ADR (including a change of path only), not when the Project last synced; the Project's last sync is `lastSync`.
- `syncAdrsOutputSchema.added` counts `restored` ADRs too, as the `adr.synced` Event counts them, so the two never disagree.

### CLI files (`apps/cli/src/adr-files.ts`, `apps/cli/src/clock.ts`)

- `readLocalAdr` reads at most `MAX_ADR_FILE_BYTES + 1` bytes, so the shared parser still sees an oversize file as too large and reports `ADR_TOO_LARGE`, and refuses symlinks and other non-regular files.
- `replaceFiles` writes every temporary file before the first rename, then renames in the given order, keeping each file's permission bits. A failure while writing changes nothing, and a crash between renames leaves a prefix of the list replaced, so callers order the list so that a rerun can finish from any prefix.
- `ensureAdrDirectory` checks that no existing part of the ADR directory leads outside its base both before and after `mkdir`, so a symbolic link that appears while the directory is created still cannot redirect ADR writes outside the repository.
- `Clock.today` returns the local-time-zone date that `adr new`, `adr status` and `adr supersede` write into an ADR, not the UTC date, so a change made late in the evening is not dated tomorrow.

### CLI commands (`apps/cli/src/commands/adr.ts`)

- `adr new` writes the file from the reservation's stored title and slug, not from the current command's input, because a replay with `--id` returns the reservation exactly as it was first made.
- When `adr new` finds its target file already exists, a file that differs from the template only in `date` is its own (a rerun on a later day renders today's date) and the command succeeds; any other difference is a `CONFLICT` and the file is left untouched. This refines ADR-0017's "an identical existing file is success".
- `localMatch` ignores an unusable `.hivemind.json` when comparing the local file with hive-mind's copy for `adr show`, so reading the copy (for example with `--project`) never fails because of a broken local binding.
- `adr supersede` parses every local ADR file and refuses if any fails, because its supersedes-cycle check needs the whole ADR graph.
- `adr supersede` rewrites the new ADR (adding `supersedes`) before the old one (marking it `superseded`), so a run that stops between the renames leaves the new ADR listing the old, which a rerun recognizes and completes by writing the old ADR.
- `MAX_COPY_PAGES` (200 pages of 100) bounds reading hive-mind's ADR copy: it covers the 9999-ADR maximum with room, and anything more is treated as a server that never ends its list.
- `planAdrUploads` packs at most 50 files per `uploadAdrContents` batch whose JSON body fits `MAX_ADR_UPLOAD_BODY_BYTES`. Because the parser refuses the control characters JSON escapes as six bytes, any valid file within the 64 KiB file limit fits a batch of its own.
- `adr sync` refuses a commit with more than `MAX_ADR_SYNC_ENTRIES` ADR files before uploading anything, because the manifest is a single request with a bounded entry list and would otherwise be refused only after every upload.

### Server routes (`apps/web/src/server/api/adrs.ts`)

- `checkAdrFile` recomputes each uploaded file's sha256 and rejects a mismatch with `ADR_SHA256_MISMATCH`, because content is stored and referenced by its hash; trusting the client's hash would let it store a file under another file's address.
- `uploadAdrContents` validates every file with `checkAdrFile` (the contract parser plus the supersedes bound) before calling `storeAdrContents`, and those checks cover everything the store checks. A refusal from the store is therefore a server bug and answers 500, never a per-file problem.
- `syncWarnings` builds an applied sync's notices only from data returned by the sync's own transaction (`syncAdrs`' reservation notices and `validateAdrSet` over the synced files), so no read after the commit can fail and turn a committed sync into an error response. A Project's first sync drops `ADR_NUMBER_UNRESERVED` notices, as ADR-0017 states.

### Database (`packages/db/src/adr.ts`, `packages/db/src/creation.ts`)

- `packages/db/src/adr.ts` never parses ADR files, because `@hivemind/db` depends only on `drizzle-orm` and `pg` and cannot import the contract's parser. The API parses every file and passes the parsed fields in; `storeAdrContents` and `syncAdrs` check only the invariants the database relies on (hash matches content, sizes, no NUL, valid numbers) and return outcome unions that `apps/web` maps to API errors.
- `reserveAdr` takes the next ADR number inside the `createOnce` callback, after the creation-replay check, so a retried reservation with the same id never uses up a number. Moving allocation before the replay check breaks ADR-0017's guarantee that a number is never handed out twice and a retry leaves no gap.
- `reserveAdr` leaves the floor out of a reservation's replay identity (`creationFingerprint`): a retry with the same id may recompute a different floor from the repository and is still a replay, which returns the original number and does not apply the new floor.
- `AdrSyncNotice`: `syncAdrs` reports reservation comparisons (unreserved number, reservation taken, slug differs) only in its answer; they are never stored or put in the `adr.synced` Event. Their codes are the contract's `ADR_WARNING_CODES`, the API writes the messages, and set-level warnings (supersedes targets and the like) come from the contract's `validateAdrSet`. A taken reservation stays visible afterwards only as `reservationTaken`.
- `packages/db/src/creation.ts` `findCreation` treats an `adr` row as a reservation only when `reserved_by_kind` is set. A row that ADR sync created for an unreserved file was never reserved, so its generated id cannot be replayed as a reservation and answers conflict.

### Tests

- `apps/web/test/adr-parser-consistency.test.ts` runs one seeded property across the ADR layers: every file `parseAdrContent` accepts is accepted by the upload route, stored by `@hivemind/db`, applied by ADR sync and returned within the contract's output schemas, and every refused file is refused by the upload route with the parser's codes. Inputs are ADR-0001's template with hostile edits; `ADR_PROPERTY_SEED=<n>` runs another seed. It exists because review found three files the parser accepted and a later layer refused: a NUL character (Postgres `text`), a title of only Unicode whitespace (`storeAdrContents` threw, so the upload answered 500) and a supersedes list longer than the output schema allows.

## Consequences

- Changing any behaviour listed here means updating this ADR in the same PR, or superseding it when the decision itself changes.
- The parser, the contract schemas and `@hivemind/db` must agree on every limit (title length unit, blank titles, control characters, supersedes length). A change to one layer's check changes all of them, and the property test in `apps/web/test/adr-parser-consistency.test.ts` fails when they drift.
- The CLI's local file writes (`replaceFiles`, `adr supersede`'s write order, `adr new`'s redated-file check) are designed so a rerun completes an interrupted command; a change to their order must keep that.
- Upload batch sizes depend on the parser refusing control characters; allowing any of them means recomputing `planAdrUploads`' guarantee that every valid file fits one request.
