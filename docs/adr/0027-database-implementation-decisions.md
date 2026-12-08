---
status: accepted
date: 2026-12-08
---

# Database implementation decisions

## Context

The decisions below cover connections, column mappings, schema constraints and the database tests in `@hivemind/db` and `apps/web`. They were recorded as code comments next to the code they constrain until [ADR-0020](0020-no-code-comments.md) banned comments; this ADR collects them so they sit with the other ADRs. [#1](https://github.com/CuriouslyCory/hive-mind/issues/1) is the stack issue. It extends ADR-0004 (Neon Postgres and Drizzle), ADR-0005 (database conventions), ADR-0007 (organizations) and ADR-0014 (coordination records and the Project lock).

## Decision

### Connections and tooling

- `getDb` in `apps/web/src/server/db.ts` creates the `pg` pool on first call, not at import, so `next build` can evaluate modules that import it without database credentials. It registers the pool with `attachDatabasePool` so a Vercel Fluid compute instance stays alive until the pool has closed its idle connections, instead of leaking them when the instance is suspended.
- `createPool` in `packages/db/src/connection.ts` gives every `pg` pool an `error` listener that only logs. Neon, PgBouncer, failovers and the browser tests' teardown close idle pooled connections server-side; pg-pool then discards the client and emits `error`, and an `error` event without a listener becomes an uncaughtException that ends the server process. `apps/web/test/db.test.ts` closes an idle connection to prove the pool survives.
- `createClient` in `connection.ts` logs a single client's `error` event instead of letting it throw. On a disconnect pg already fails the query in flight and every later one, which callers handle; the event itself would only become an uncaughtException.
- `describeConnectionError` and `describeFailure` in `connection.ts` log only an error's code and message, and those of its `cause` (Drizzle wraps pg's error there), never the error object, because pg-pool attaches the client to the error and the client holds the connection parameters, password included.
- `packages/db/src/connection.ts` is imported by `migrate.ts`, which Node runs directly with type stripping (ADR-0004), so it may import only packages and Node builtins and use only erasable TypeScript syntax.
- `packages/db/drizzle.config.ts` falls back to an empty `DATABASE_URL_UNPOOLED`, because `drizzle-kit generate` only diffs the schema against the snapshots in `packages/db/migrations` and never connects, so it must run with no database URL set. Only connecting commands such as `studio` need the URL.

### Column mappings and SQL

- `xid8` in `packages/db/src/columns.ts` maps Postgres `xid8` to a decimal string, never a JavaScript number. node-postgres returns types it cannot parse as text, and converting a 64-bit transaction id to a number would lose precision above 2^53.
- `bigserialString` in `columns.ts` reads `bigserial` columns (such as `event.seq`) as decimal strings for the same reason (node-postgres returns int8 as text). Its type declares `notNull` and `default`, so Drizzle omits the column on insert and Postgres fills it from the column's own sequence.
- `clockMillisSql` in `packages/db/src/coordination.ts` selects `clock_timestamp()` as epoch milliseconds (int8) and `dateFromMillis` converts it, because Drizzle's driver session returns timestamps from raw SQL as text in the server's format rather than as Dates.
- Internal Project bookkeeping is written in raw SQL so the Project's `updated_at`, which the Project DTO shows, does not change; Drizzle's `update()` would set it (ADR-0005), making an allocation, sweep or sync look like a Project edit. This covers `allocatePlanNumber` in `coordination.ts` (`next_plan_number`), `takeNextAdrNumber` in `packages/db/src/adr.ts` (`next_adr_number`), `sweepProject` in `packages/db/src/sweep.ts` (`coordination_swept_at`) and the `adr_synced_*` columns. None of these columns is part of the Project DTO. This is the converse of ADR-0005's rule that raw SQL must set `updated_at` itself: here leaving it alone is the point.
- In the Unclaimed Plan query in `apps/web/src/server/dashboard/home.ts`, the `idleSince` expression is wrapped in `sql` before selection, because Drizzle drops table qualifiers from columns at the top level of a single-table select list, which would break its correlated subqueries.

### Schema constraints (`packages/db/src/schema`)

- Every coordination and ADR table (`adr`, `adr_content`, `agent_session`, `event`, `plan`, `scope`, `scope_collection_batch`, `task`) stores a non-null `project_id`, and every reference between them is a composite foreign key that includes it, against a unique `(id, project_id)` target, so the database rejects a reference into another Project. Foreign keys to Projects and to these records restrict deletes, so history is never removed as a side effect. Statuses are `text` columns with check constraints whose values come from the TypeScript constant lists in `coordination.ts`. `packages/db/test/conventions.test.ts` enforces the `project_id` columns and composite references.
- `agent_session_attached_task_check` in `coordination.ts` requires `attached_plan_id` whenever `attached_task_id` is set, because Postgres does not check a composite foreign key when any of its columns is null, so a Task without its Plan would escape `agent_session_attached_task_fk`.
- `project.organization_id` in `project.ts` restricts deletes rather than cascading: Projects own Plans, Tasks, Sessions and Events, so deleting an organization must deal with its Projects explicitly instead of dropping that history. Organization deletion is disabled (ADR-0007).
- `deviceCode` in `auth.ts` names its unique constraints explicitly (`device_code_device_code_unique`, `device_code_user_code_unique`), because drizzle-kit's default constraint names use the camelCase property keys rather than the snake_case column names.
- `oneOf` in `checks.ts` builds a check-constraint expression with `sql.raw` and unescaped quoting, so it may be given only schema constants, never input.
- better-auth's Drizzle adapter looks each table up by the schema export whose name equals better-auth's model name, so the exports in `auth.ts` (plugin tables included) must keep those names; `schemaDrift` in `apps/web/test/auth-schema.test.ts` fails when one is missing or renamed.

### Writes

- `packages/db/src/plan.ts` and `packages/db/src/adr.ts` end a transaction early by throwing an `Outcome` error, which rolls back what the transaction wrote and, inside `createOnce`, its savepoint; `returningOutcome` turns it back into a value for the caller. Returning a refusal instead of throwing would commit the writes made before it.
- `assertStorableText` in `plan.ts` rejects NUL characters before writing, because Postgres `text` and `jsonb` cannot store them. The API's input schemas already refuse control characters; this guard keeps any other caller of `@hivemind/db` from reaching the database with one.
- `createOrReuseProject` in `packages/db/src/project.ts` takes no lock: the insert skips on the unique `(organization_id, slug)` constraint, which waits for a concurrent insert of the same slug to commit or roll back, and the follow-up select then sees the winner. It must run at READ COMMITTED so that select takes a fresh snapshot, and it compares inputs exactly, so callers normalize them first. It retries insert-then-select (at most three attempts) only for a Project deleted between the two statements; Projects are not deleted, so one retry is enough in practice.

### Migration and test harness checks

- The CI drift check compares the Drizzle schema with drizzle-kit's migration snapshots, not with the migration SQL, so a statement deleted from a migration's SQL would pass it. `packages/db/test/migrations.test.ts` therefore compares every key, constraint and index the schema declares (`schemaKeys`) with the migrated database's catalog (`databaseKeys`). Both, in `packages/db/test/support/schema.ts`, describe structure (tables, columns, uniqueness, referential actions), not names, because drizzle-kit derives default constraint names with the casing applied while Drizzle's own `getName()` does not.
- `dropDatabase` in `packages/db/src/testing/harness.ts` waits up to 5 seconds for the test database's backends to exit before `drop database ... with (force)`, because pg-pool's `end()` resolves before its clients' backends have exited: a forced drop would terminate them, and a client still ending would emit an unhandled error that fails the run. `force` is kept only for connections a test leaked.

## Consequences

- A new pool or client must come from `createPool` or `createClient`, and connection errors must be logged through `describeFailure`, never as objects.
- A new int8 or `xid8` column that can exceed 2^53 must read as a decimal string, like `xid8` and `bigserialString`.
- A new Project-owned table needs a non-null `project_id`, composite foreign keys to other Project-owned tables and an entry in `conventions.test.ts`; a nullable column in a composite key needs a check like `agent_session_attached_task_check`.
- A new internal counter or bookkeeping column on `project` is written in raw SQL and kept out of the Project DTO.
- Changing any behaviour listed here means updating this ADR in the same PR.
