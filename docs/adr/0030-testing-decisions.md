---
status: accepted
date: 2026-12-08
---

# Testing decisions

## Context

The decisions below about how the test suites, browser tests and CLI smoke tests are built were recorded as code comments until [ADR-0020](0020-no-code-comments.md) banned comments. This ADR collects them so they sit with the other ADRs. They extend ADR-0008 (Vitest, Playwright and the database harness), ADR-0012 and ADR-0023 (the CLI's native builds and smoke tests), ADR-0014 and ADR-0010 (concurrency and feed tests) and ADR-0015 (the pinned older reader). [#1](https://github.com/CuriouslyCory/hive-mind/issues/1) is the stack issue.

## Decision

### CI and native smoke tests (`.github/workflows`, `apps/cli/scripts/smoke.ts`)

- CI (`.github/workflows/ci.yml`) runs the browser tests with `E2E_SERVER=start`, serving a `pnpm build` with `next start`, so they exercise production mode. There better-auth names its cookies `__Secure-…` and marks them Secure even over http on localhost, so the sign-in helper in `apps/web/test/e2e/support.ts` writes cookies under that name when `E2E_SERVES_BUILD` is set (`apps/web/test/e2e/e2e-env.ts`). The app server under test gets its own throwaway env from `e2e-env.ts`, not the build placeholders.
- The Linux smoke test in `.github/workflows/cli-native.yml` runs inside `dbus-run-session` with an unlocked `gnome-keyring-daemon`, so the libsecret credential roundtrip exercises a real Secret Service. `smoke.ts` also runs `secret-tool` without the bus and requires the store to report unavailable.
- The macOS smoke test relies on the GitHub runner's login keychain being unlocked, so the Keychain roundtrip needs no prompt.
- `smoke.ts` runs `codesign --verify --strict` on the archived Darwin binary, which is what ships, because an invalid signature still runs on Intel Macs: running the binary would not catch the x86_64 signing problem that `signAdHoc` fixes (ADR-0023).
- The Keychain roundtrip in `smoke.ts` uses the runner's real `HOME`, because the login keychain lives there. The probe uses a unique service name and deletes its item, and checks that the addon was loaded from an exact 0600 copy in the 0700 `~/Library/Caches/hivemind/native` (ADR-0012) with nothing extracted into `TMPDIR`.
- The tampered-addon check in `smoke.ts` unsets `TMPDIR` by passing `TMPDIR: undefined`, relying on `spawn` leaving out variables whose value is undefined.

### Browser tests (`apps/web/playwright.config.ts`, `apps/web/test/e2e`)

- `playwright.config.ts` picks the random `E2E_DATABASE_URL` only when it is not already set, because the config is evaluated in the runner and again in each worker; workers inherit the runner's value, so all agree on one database.
- The suite runs with `workers: 1`, because all specs share one app server and database, even though each test creates its own Users.
- The web server's readiness URL is `/api/auth/ok`, because it answers without touching the database, which may not exist yet when the server starts.
- `global-setup.ts` drops the run's freshly created `hivemind_e2e_*` database itself when migration fails, because Playwright runs no teardown when global setup throws and every run names a new database. A failed drop is only logged, so it does not replace the migration error.
- `support.ts` writes Users, login sessions and memberships directly with better-auth's `testUtils` (ADR-0008), but Projects and coordination data (Plans, Tasks, claims, Sessions, Scopes) only through `/api/v1` with a bearer token, so every change writes the same Events a CLI would. The one exception is `insertFutureEvent`, which inserts an Event row as a newer deployment would ([#15](https://github.com/CuriouslyCory/hive-mind/issues/15)), since the API accepts only this build's vocabulary.
- `canary()` in `support.ts` builds leak markers from letters, digits and `_` only, so no JSON or HTML escaping can alter them, and a plain substring search over SSE text, RSC bodies and page HTML reliably proves a withheld Event detail never reached the browser.
- `captureEventStreams` in `support.ts` wraps `window.fetch` in an init script and tees each Event stream body into a window global, because Playwright's `response.body()` waits for the stream to end, which happens only at the server's rotation. It must be installed before the pages open.
- The home page's refresh timer is scheduled only when the `Freshness` client component mounts (`apps/web/src/app/(app)/_home/freshness-controller.ts`), although the server render already says "live". Fake-clock specs such as `home.spec.ts` wait for Freshness's `<time>` to appear before advancing the clock, or they skip a timer that does not exist yet.

### Vitest configuration and shared helpers

- `defineProjectConfig` in `packages/config/vitest/base.ts` merges overrides with Vite's `mergeConfig`, which concatenates arrays, so a workspace's `test.include` adds to the base `test/**/*.test.ts` pattern instead of replacing it.
- `describeDb` in `packages/db/src/testing/harness.ts` reports a skipped database suite with `process.stderr.write`, not `console`, because Vitest drops console output from files whose tests are all skipped, which would make the skip silent.
- A test that stubs env vars for a lazily configured singleton, such as `apps/web/test/db.test.ts` for `getDb`, creates the singleton in `beforeAll` right after stubbing, because the environment is read on first use and the shared config's `unstubEnvs: true` removes the stubs before each test.
- Unit tests never import `apps/web/src/design-system/index.ts`, which re-exports `fonts.ts`, because `next/font` calls work only inside a Next build. `apps/web/test/design-system.test.ts` imports each component module directly, and tests that render the root layout mock `../src/design-system/fonts` with stand-in class names.
- Tests resolve fixture and source paths with `fileURLToPath(new URL(…, import.meta.url))`, never `URL.pathname` (`packages/contract/test/adr.test.ts`, `packages/contract/test/boundaries.test.ts`), because `pathname` keeps percent-encoding: a checkout path containing a space would not be found, and the boundary check would silently scan nothing.
- `packages/contract/test/boundaries.test.ts` checks the contract's imports against an allowlist, not a denylist, so any new dependency needs a deliberate edit there. Importing server code (the database, better-auth, Next) would drag it into the compiled CLI binary and tie the wire contract to implementation details (ADR-0009).

### Database concurrency tests (`packages/db/test`, `apps/web/test`, `packages/tracker/test`)

- Tests that race several logins on one pool (the concurrent first-login case in `apps/web/test/auth.test.ts`) first open the pool's connections with parallel `pg_sleep` queries; otherwise the first login takes the one idle connection and finishes before the others connect, so the race is never exercised.
- The coordination race tests (`packages/db/test/coordination-races.test.ts`, `holdProjectLock` in `packages/db/test/support/lifecycle.ts`) hold the Project's coordination lock in one transaction while contenders queue behind it, relying on Postgres granting advisory-lock waiters in arrival order, so the order in which operations are started is the order in which they run.
- The ADR race tests (`packages/db/test/adr-races.test.ts`, `holdProjectRow` and `queueBehindRow`) hold a row lock on the Project row from a separate connection, so the first operation takes the Project lock and reads before it blocks on the row while later ones queue on the Project lock. Without this every operation could finish before the next starts; with it, removing the Project lock makes every operation read the same state before any writes, and the tests fail.
- The safe-horizon feed tests in `packages/db/test/event-feed.test.ts` run against real concurrent transactions, and the horizon is cluster-wide: a transaction in another test file's database holds it back as much as one in this file. Assertions that an Event is withheld therefore rely only on transactions this file holds open, assertions that an Event arrives poll with a deadline, and an `afterEach` rolls back every held transaction so a failed assertion cannot hold the horizon back for other files.
- Lifecycle, claim and sweep tests (helpers in `packages/db/test/support/lifecycle.ts`: `dbNow`, `ago`, `later`, `sessionAged`, `setClaim`) set heartbeat and lease times relative to the database clock and never sleep, because eligibility is decided by database time (ADR-0014): sleeping is slow and races the 5- and 30-minute thresholds.
- The server-closed-connection tests in `packages/db/test/connection.test.ts` prove that `createPool` and `createClient` attach `error` listeners without asserting on them: without a listener, a terminated connection's `error` event becomes an uncaught exception, which Vitest reports as an unhandled error that fails the run.
- Lock-wait helpers (for example `waitForLockWait` in `packages/tracker/test/store.test.ts`) poll `pg_stat_activity` outside any transaction, because Postgres caches `pg_stat_activity` for the duration of a transaction, so a poll inside one would never see a backend start waiting.

### CLI tests (`apps/cli/test`)

- The `adr supersede` crash-between-renames test lives in `adr-supersede-crash.test.ts`, apart from `adr.test.ts`, because it mocks `node:fs/promises` `rename` to fail with EIO and a Vitest `vi.mock` applies to the whole file.
- `stalledThenAborted` in `commands.test.ts` aborts only after the fake fetch has handed out its stalled response, not on an independent timer, because an abort before the request is sent is a plain cancellation rather than a lost answer, and a timer races the request on a slow runner.
- Tests that compare `.hivemind.json` discovery results (`config.test.ts`) create their scratch directory with `realpathSync(mkdtempSync(…))`, because on macOS `tmpdir()` is behind a symlink and discovery reports physical paths.
- `released` in `config.test.ts` holds every spawned CLI process at a file-system barrier until all have started, then releases them together, because process start-up otherwise spreads the writers out and a read-then-write race can go unseen.
- `coordination-binary.test.ts` runs the shipped binary as an agent does: no TTY and a stdin pipe that is never closed, because agent harnesses often leave it open and a command must not wait on stdin unless given `-`. A per-command timeout turns such a hang into a test failure instead of a stuck suite.
- `helpers/binaries.ts` provides `runAsync` beside `run`, because `spawnSync` blocks the event loop and would starve fixtures that live in the test process, such as an HTTP server.
- `gitFixture` (`helpers/git-fixture.ts`) runs git with `HOME` set to the scratch directory and a fixed author and committer, so a developer's `~/.gitconfig` (commit signing, hooks, `init.defaultBranch`) can never change or break the `adr` command tests.
- `npm-launcher.test.ts` runs `npm` from a temporary working directory, because npm run inside the repository reads the root `package.json`, whose `devEngines` asks for pnpm, and refuses.

### Event compatibility (`apps/web/test/event-projection.test.ts`)

- `OLDER_RELEASE_REASONS` pins the claim release reasons of a reader built before [#14](https://github.com/CuriouslyCory/hive-mind/issues/14) added `stolen`, written out rather than derived from today's contract, so later vocabulary changes cannot quietly change what that older build knew. It is never updated when reasons or types are added; if today's `CLAIM_RELEASE_REASONS` drops one of them, the test no longer stands for a real build and must be revisited.

## Consequences

- Changing a listed technique means updating this ADR; removing one (a barrier, a lock holder, a deadline poll) usually makes a race test pass without exercising the race.
- New database race tests follow the same pattern: separate connections, a lock holder that fixes the order, and times relative to the database clock rather than sleeps.
- Browser tests must pass under both `next dev` and `E2E_SERVER=start`, since cookie names and prerendering differ between them.
- The pinned older reader and the contract import allowlist are edited deliberately, never to make a failing test pass.
