---
status: accepted
date: 2026-12-08
---

# Build, CI and operations decisions

## Context

Decisions about the GitHub Actions workflows, the CLI release pipeline, the toolchain and how `apps/web` behaves under `next build` were recorded as code comments next to the code until [ADR-0020](0020-no-code-comments.md) banned comments. This ADR collects them so they sit with the other ADRs. It extends ADR-0002 (toolchain), ADR-0003 (Next.js on Vercel), ADR-0004 (migrations and preview database branches), ADR-0008 (CI tests) and ADR-0012 (CLI releases). [#1](https://github.com/CuriouslyCory/hive-mind/issues/1) is the stack issue.

## Decision

### All workflows (`.github/workflows/`)

- Every third-party action is pinned to a full commit SHA followed by the release tag it corresponds to (`# v7.0.1`), so the pin is immutable while readers and update tooling can still see the version. `packages/comment-lint` treats such a version tag as a directive (`VERSION_TAG` in `src/scan.ts`), which refines ADR-0020's directive list.
- Jobs that install dependencies use `pnpm/setup` with `node-version-file: .nvmrc` and `require-lockfile: true`. It installs the pnpm version from `package.json` and Node from `.nvmrc` and runs a frozen-lockfile install (failing if `pnpm-lock.yaml` is missing), so those jobs have no `actions/setup-node` step.

### CI (`.github/workflows/ci.yml`)

- The concurrency group is per workflow and ref, and `cancel-in-progress` is true only for pull requests: a new push cancels a PR's older run, while runs on `main` always finish so every merged commit gets a result.
- The `pnpm build` step sets an obviously fake placeholder for every required server variable, because env validation is never skipped (ADR-0003). The build creates no auth instance or database pool, nothing connects to `DATABASE_URL`, and CI never migrates (ADR-0004).
- The migration drift check runs even when an earlier step failed, as long as dependencies installed (`!cancelled() && steps.setup.outcome == 'success'`), so one run reports both test failures and drift. It checks `git status --porcelain --untracked-files=all` as well as `git diff`, because a newly generated `.sql` file is untracked and invisible to `git diff`.
- The e2e job caches `~/.cache/ms-playwright` keyed on the exact Playwright version (pinned in `apps/web/package.json`), because the browser build is tied to it. A cache hit restores only the browser, so Chromium's system libraries are still installed from apt on every run.

### CLI native builds (`.github/workflows/cli-native.yml`)

- The concurrency group starts with `github.workflow`. When `release.yml` calls this workflow through `workflow_call`, `github.workflow` is "Release", so a release build gets its own group and a PR run never cancels it, while PR pushes still cancel older PR runs.
- darwin-x64 builds on `macos-15-intel`, the last Intel macOS runner image GitHub offers (`macos-13` was retired). It cannot move to a newer image without losing native Intel builds (ADR-0012).

### Release (`.github/workflows/release.yml`, `apps/cli/scripts/release.sh`, `apps/cli/scripts/npm-packages.ts`)

- The plan job treats a version as released only when `releases/tags/v<version>` resolves (that endpoint ignores drafts, so the release is published) and the launcher package, which is published last, is on npm. A partial publish therefore runs again.
- The draft and publish jobs install no dependencies, because the release scripts use only Node built-ins, and use `actions/setup-node` with the exact Node release from `.nvmrc`. gzip output and `npm pack` tarballs depend on the Node and npm versions, and a rebuild of the same commit must produce the same bytes to pass the compare-never-overwrite checks.
- The launcher check installs only the launcher and the runner's own `-linux-x64` package, because npm refuses to install another platform's package when it is named explicitly.
- No `npm` command runs with the repository root as its project, because the root `package.json` declares pnpm in `devEngines` and that makes every npm command fail. `release.yml` runs npm from `$RUNNER_TEMP`, `release.sh` `cmd_npm_publish` from an empty temp directory with absolute paths (npm would otherwise walk up from `dist/npm` to the root `package.json`), and `npm-packages.ts` `npmPack` from the package's own directory so npm reads that manifest.
- The verified npm tarballs artifact is kept for 30 days, as long as GitHub allows re-running a run's jobs, so "Re-run failed jobs" can always finish a partial publish from the same verified tarballs.
- The publish job has `id-token: write` only because npm trusted publishing and provenance authenticate with a GitHub OIDC token.
- Before publishing, the publish job re-downloads the draft release's assets and verifies them and the npm tarballs' binaries against each other, so what reaches npm is exactly what the approved draft holds.
- The npm publish step needs npm 11.5.1 or newer, because trusted publishing (OIDC) requires it. `NPM_TOKEN` exists only to bootstrap packages that have no trusted publisher yet and is left unset afterwards. Provenance is requested only when the repository is public, because npm refuses it from a private one.
- `release.sh` `release_json` finds a release by paging the releases list rather than `releases/tags/<tag>`, because the tags endpoint skips drafts. The list can lag a just-created release by seconds, so `cmd_draft` uses the creation response for a release it has just created.
- `cmd_draft` uploads assets to the uploads API by release id instead of `gh release upload <tag>`, because `gh` finds a draft through the same lagging list.

### Preview database branch cleanup (`.github/workflows/cleanup-neon.yml`)

- The workflow never logs a git branch name, a Neon branch id or a Neon response body, because the repository's Actions logs are public; it reports only HTTP status codes and generic outcomes.

### Toolchain (`pnpm-workspace.yaml`)

- `allowBuilds` sets `bun: false`. The `bun` package's postinstall moves the platform binary into `bun/bin`, mutating the pnpm store, and if the optional `@oven/bun-*` package is missing it falls back to a nested `npm install` or a registry download with no integrity check. `apps/cli/scripts/build.ts` resolves the lockfile-verified `@oven/bun-*` binary itself (ADR-0012), so the shim is unused. This adds a third entry to ADR-0002's `allowBuilds` list.

### `apps/web` under `next build`

- `apps/web/src/env.ts` `envSchema` is the single source of truth for the server's environment variable names. Server variables never use the `HIVEMIND_` prefix, which belongs to the CLI (CONTEXT.md), and there is no switch to skip validation.
- `parseEnv` and `readCronSecret` name invalid variables but never include their values, so secrets cannot leak into logs or error pages.
- `env` (`apps/web/src/env.ts`) and `auth` (`apps/web/src/server/auth.ts`) are Proxies that parse `process.env` or create the better-auth instance on first property access, not at import. This is how ADR-0003's lazy singletons are built: `next build` can bundle and import route modules without secrets, and a missing or invalid variable fails the first request with an error naming it.
- `apps/web/src/proxy.ts` `config.matcher` must be a literal, because Next.js reads it at build time. It excludes `/api` (API clients need a 401, not a redirect), `_next/`, files with an extension, `/sign-in` and `/welcome`. This refines ADR-0003: the landing page `/welcome` is also public.
- The Event stream routes (`apps/web/src/app/api/v1/projects/[id]/events/stream/route.ts` and `apps/web/src/app/api/dashboard/projects/[projectId]/events/stream/route.ts`) export no `runtime`: they run on Node.js, the default, because Cache Components rejects a `runtime` segment export.
- `apps/web/src/app/api/cron/coordination/route.ts` `GET` awaits `connection()` before handling, which stops prerendering there, so `next build` never runs the coordination sweep.
- `apps/web/src/server/cron.ts` `createCronHandler` reads the request's `authorization` header before its `try`, because during `next build` reading request data throws the framework's signal to stop prerendering, and catching it would turn the route into a prerendered 500.
- `apps/web/src/server/login-session.ts` `getLoginSession` awaits `headers()` before touching `auth`, because during prerendering `headers()` is where rendering stops, while touching the lazy `auth` instance would read the auth environment at build time.
- `packages/db/src/preview-credentials.ts`, like `migrate.ts`, runs directly under Node with type stripping during the Vercel build (ADR-0004), so it imports only packages, Node built-ins and `connection.ts`, and uses only erasable TypeScript syntax.

## Consequences

- Changing any behavior listed here means updating this ADR in the same PR; the workflow and source files no longer explain it.
- Updating a pinned action means changing both the SHA and its `# vX.Y.Z` tag together; a tag that no longer matches its SHA misleads readers and update tooling.
- The release pipeline's rerun safety depends on byte-identical rebuilds (exact Node from `.nvmrc`, no dependency install in the draft and publish jobs, ADR-0023's archive rules) and on the 30-day artifact retention. Changing any of them can make a rerun fail or publish something the draft does not hold.
- Any new workflow step that runs npm must run it outside the repository root's project, and any new log line in `cleanup-neon.yml` must not print branch names, ids or response bodies.
- New server code that reads the environment, request data or `auth` must keep `next build` free of secrets and side effects: read request data before any `try`, and stop prerendering (`connection()` or `headers()`) before touching lazy singletons.
